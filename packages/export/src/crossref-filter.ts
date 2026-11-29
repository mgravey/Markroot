/** Name of the filter in Pandoc's in-memory file system. */
export const CROSSREF_FILTER_FILE = 'markroot-crossref.lua';

/**
 * Pandoc Lua filter that numbers and cross-references like Markroot's live preview, so exports print "Figure 1"
 * instead of the missing citation `(fig-area?)`:
 *
 * - Figures (Markdown figures, labeled images and `#fig-` divs, the div before its sub-figures), tables and display
 *   equations are numbered in document order; every table and display equation counts, as in the preview.
 * - Sections are numbered hierarchically unless `number-sections: false` (top level or under `format`); headings with
 *   `.unnumbered` are skipped. Numbers are written into the heading text so every output format agrees.
 * - Citations whose keys all start with `fig-`, `tbl-`, `eq-` or `sec-` become internal links ("Figure 2"), or stay
 *   as literal `@key` when the label does not exist. It must run before citeproc.
 * - Typst: figure numbering is turned off because captions already carry the number, and numbered equations use a
 *   scoped `math.equation` numbering so they keep Typst's right-aligned layout and labels.
 */
export const CROSSREF_FILTER = String.raw`
local NAMES = { fig = 'Figure', tbl = 'Table', eq = 'Equation', sec = 'Section' }
local typst = FORMAT == 'typst'
local labels = {}
local counts = { figure = 0, table = 0, equation = 0 }
local sections = {}
local number_sections = true

local function is_crossref(id)
  local prefix = id and id:match('^(%a+)%-')
  return prefix ~= nil and NAMES[prefix] ~= nil
end

local function is_false(value)
  if value == nil then return false end
  if type(value) == 'boolean' then return not value end
  return pandoc.utils.stringify(value) == 'false'
end

local function read_number_sections(meta)
  if meta['number-sections'] ~= nil then return not is_false(meta['number-sections']) end
  if type(meta.format) == 'table' then
    for _, format in pairs(meta.format) do
      if type(format) == 'table' and format['number-sections'] ~= nil then
        return not is_false(format['number-sections'])
      end
    end
  end
  return true
end

local function with_label(blocks, label)
  local lead = pandoc.Inlines(label .. '.')
  blocks = pandoc.Blocks(blocks or {})
  local first = blocks[1]
  if first and (first.t == 'Plain' or first.t == 'Para') then
    local content = pandoc.Inlines(lead)
    if #first.content > 0 then
      content:insert(pandoc.Space())
      content:extend(first.content)
    end
    blocks[1] = pandoc.Plain(content)
  else
    blocks:insert(1, pandoc.Plain(lead))
  end
  return blocks
end

local function has_image(block)
  local found = false
  block:walk({ Image = function() found = true end })
  return found
end

local function equation(math, id)
  counts.equation = counts.equation + 1
  local number = counts.equation
  if id and is_crossref(id) then labels[id] = 'Equation ' .. number end
  if typst then
    local body = pandoc.write(pandoc.Pandoc({ pandoc.Plain({ math }) }), 'typst'):gsub('%s+$', '')
    local label = id and (' <' .. id .. '>') or ''
    return pandoc.RawInline('typst',
      '#[#set math.equation(numbering: _ => "(' .. number .. ')")\n' .. body .. label .. ']')
  end
  local numbered = pandoc.Math('DisplayMath', math.text .. ' \\qquad (' .. number .. ')')
  if id then return pandoc.Span({ numbered }, { id = id }) end
  return numbered
end

local function number_inlines(inlines)
  local out = pandoc.Inlines({})
  local index = 1
  while index <= #inlines do
    local item = inlines[index]
    if item.t == 'Math' and item.mathtype == 'DisplayMath' then
      local next_index = index + 1
      while inlines[next_index] and (inlines[next_index].t == 'Space' or inlines[next_index].t == 'SoftBreak') do
        next_index = next_index + 1
      end
      local candidate = inlines[next_index]
      local id, rest
      if candidate and candidate.t == 'Str' then id, rest = candidate.text:match('^{#([%w_:.%-]+)}(.*)$') end
      out:insert(equation(item, id))
      if id then
        if rest ~= '' then out:insert(pandoc.Str(rest)) end
        index = next_index
      end
    else
      out:insert(item)
    end
    index = index + 1
  end
  return out
end

local number_blocks

local function figure(content, caption, attr)
  counts.figure = counts.figure + 1
  local label = 'Figure ' .. counts.figure
  if is_crossref(attr.identifier) then labels[attr.identifier] = label end
  return pandoc.Figure(number_blocks(content), { long = with_label(caption, label) }, attr)
end

local function header(block)
  local number
  if number_sections and not block.classes:includes('unnumbered') then
    sections[block.level] = (sections[block.level] or 0) + 1
    for level = block.level + 1, 6 do sections[level] = 0 end
    local parts = {}
    for level = 1, block.level do
      if (sections[level] or 0) > 0 then parts[#parts + 1] = tostring(sections[level]) end
    end
    number = table.concat(parts, '.')
  end
  if is_crossref(block.identifier) then labels[block.identifier] = number and ('Section ' .. number) or 'Section' end
  if number then
    local content = pandoc.Inlines({ pandoc.Span(pandoc.Inlines(number), { class = 'header-section-number' }) })
    content:insert(pandoc.Space())
    content:extend(block.content)
    block.content = content
  end
  return block
end

local function number_block(block)
  local t = block.t
  if t == 'Header' then return header(block) end
  if t == 'Figure' then return figure(block.content, block.caption.long, block.attr) end
  if t == 'Table' then
    counts.table = counts.table + 1
    local label = 'Table ' .. counts.table
    if is_crossref(block.identifier) then labels[block.identifier] = label end
    block.caption.long = with_label(block.caption.long, label)
    return block
  end
  if t == 'Div' then
    if block.identifier:match('^fig%-') then
      local content = pandoc.Blocks(block.content)
      local caption
      local text = block.attributes['fig-cap']
      if text then
        caption = pandoc.read(text, 'markdown').blocks
        block.attributes['fig-cap'] = nil
      else
        local last = content[#content]
        if #content > 1 and last.t == 'Para' and not has_image(last) then
          caption = pandoc.Blocks({ last })
          content:remove(#content)
        end
      end
      return figure(content, caption, block.attr)
    end
    block.content = number_blocks(block.content)
    return block
  end
  if t == 'Para' or t == 'Plain' then
    local only = #block.content == 1 and block.content[1]
    if t == 'Para' and only and only.t == 'Image' and only.identifier ~= '' then
      local attr = only.attr
      only.attr = pandoc.Attr('', only.classes, only.attributes)
      return figure({ pandoc.Plain({ only }) }, pandoc.Blocks({ pandoc.Plain(only.caption) }), pandoc.Attr(attr.identifier))
    end
    block.content = number_inlines(block.content)
    return block
  end
  if t == 'BlockQuote' then
    block.content = number_blocks(block.content)
    return block
  end
  if t == 'BulletList' or t == 'OrderedList' then
    for index, item in ipairs(block.content) do block.content[index] = number_blocks(item) end
    return block
  end
  return block
end

number_blocks = function(blocks)
  local out = pandoc.Blocks({})
  for _, block in ipairs(blocks) do out:insert(number_block(block)) end
  return out
end

local function resolve(cite)
  for _, citation in ipairs(cite.citations) do
    if not is_crossref(citation.id) then return nil end
  end
  local out = pandoc.Inlines({})
  for index, citation in ipairs(cite.citations) do
    if index > 1 then out:extend({ pandoc.Str(','), pandoc.Space() }) end
    if #citation.prefix > 0 then
      out:extend(citation.prefix)
      out:insert(pandoc.Space())
    end
    local label = labels[citation.id]
    if label then
      out:insert(pandoc.Link(pandoc.Inlines(label), '#' .. citation.id))
    else
      out:insert(pandoc.Str('@' .. citation.id))
    end
    out:extend(citation.suffix)
  end
  return out
end

function Pandoc(doc)
  number_sections = read_number_sections(doc.meta)
  doc.blocks = number_blocks(doc.blocks)
  doc = doc:walk({ Cite = resolve })
  if typst then doc.blocks:insert(1, pandoc.RawBlock('typst', '#set figure(numbering: none)')) end
  return doc
end
`;
