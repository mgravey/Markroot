import { memo, type ReactNode } from 'react';
import { AgentGuideLink } from '../components/AgentGuideLink.js';
import { BuildInfo } from '../components/BuildInfo.js';
import { OfflineSettings } from '../components/OfflineSettings.js';
import { projectLabels } from '../components/project-labels.js';
import { Check, Moon, RefreshCw, Sun, X } from 'lucide-react';
import { MAX_VIEWER_WIDTH, MIN_VIEWER_WIDTH, type AgentChannelFolder, type MarkrootSettings } from '@markroot/settings';

export interface AiModelSetupState {
  readonly phase: 'checking' | 'downloading' | 'ready' | 'unavailable';
  readonly message: string;
  readonly loaded?: number;
}

export const SettingsPanel = memo(function SettingsPanel({
  settings,
  aiModelSetup,
  voiceModelSetup,
  agentFolder,
  allowedAgentFolders,
  onChange,
  onAiCommitSuggestionsChange,
  onAiVoiceCommentsChange,
  onAgentConsentChange,
  onAddAgentInstructions,
  agentInbox,
}: {
  settings: MarkrootSettings;
  aiModelSetup: AiModelSetupState | undefined;
  voiceModelSetup?: AiModelSetupState | undefined;
  agentFolder: { readonly name: string; readonly id: string | undefined } | undefined;
  allowedAgentFolders: readonly AgentChannelFolder[];
  onChange(settings: MarkrootSettings): void;
  onAiCommitSuggestionsChange(enabled: boolean): void;
  onAiVoiceCommentsChange?: (enabled: boolean) => void;
  onAgentConsentChange(folder: AgentChannelFolder, allowed: boolean): void;
  onAddAgentInstructions(): void;
  agentInbox?: ReactNode;
}) {
  const fontOptions = (
    <>
      <option value="serif">Source Serif</option>
      <option value="sans">Manrope</option>
      <option value="mono">IBM Plex Mono</option>
    </>
  );
  return (
    <div className="inspector-body">
      <div className="theme-picker">
        <button
          className={settings.theme === 'light' ? 'active' : ''}
          aria-pressed={settings.theme === 'light'}
          onClick={() => onChange({ ...settings, theme: 'light' })}
        >
          <Sun size={15} />
          Light
        </button>
        <button
          className={settings.theme === 'dark' ? 'active' : ''}
          aria-pressed={settings.theme === 'dark'}
          onClick={() => onChange({ ...settings, theme: 'dark' })}
        >
          <Moon size={15} />
          Dark
        </button>
        <button
          className={settings.theme === 'system' ? 'active' : ''}
          aria-pressed={settings.theme === 'system'}
          onClick={() => onChange({ ...settings, theme: 'system' })}
        >
          System
        </button>
      </div>
      <div className="section-label">
        <span>Typography</span>
      </div>
      <div className="typography-settings">
        <label className="field">
          <span>Source font</span>
          <select
            value={settings.sourceFont}
            onChange={(event) =>
              onChange({ ...settings, sourceFont: event.target.value as MarkrootSettings['sourceFont'] })
            }
          >
            {fontOptions}
          </select>
        </label>
        <label className="field">
          <span>Source size</span>
          <input
            type="number"
            min="12"
            max="28"
            value={settings.sourceFontSize}
            onChange={(event) =>
              onChange({ ...settings, sourceFontSize: boundedFontSize(event.target.value, settings.sourceFontSize) })
            }
          />
        </label>
        <label className="field">
          <span>Viewer font</span>
          <select
            value={settings.viewerFont}
            onChange={(event) =>
              onChange({ ...settings, viewerFont: event.target.value as MarkrootSettings['viewerFont'] })
            }
          >
            {fontOptions}
          </select>
        </label>
        <label className="field">
          <span>Viewer size</span>
          <input
            type="number"
            min="12"
            max="28"
            value={settings.viewerFontSize}
            onChange={(event) =>
              onChange({ ...settings, viewerFontSize: boundedFontSize(event.target.value, settings.viewerFontSize) })
            }
          />
        </label>
        <label className="field">
          <span>A4 font size (pt)</span>
          <select
            value={settings.viewerA4FontSize}
            onChange={(event) => onChange({ ...settings, viewerA4FontSize: Number(event.target.value) })}
          >
            {Array.from({ length: 33 }, (_, index) => 8 + index / 2).map((size) => (
              <option key={size} value={size}>
                {size} pt
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="microcopy">
        A4 uses 12 pt by default. Choose a smaller size to fit more text or use − and + to zoom the whole page. Viewer
        size applies to continuous and Visual views. These settings do not change exports.
      </p>
      <div className="field viewer-width-field">
        <label htmlFor="viewer-spacing">Viewer line spacing</label>
        <div>
          <input
            id="viewer-spacing"
            type="range"
            min="1"
            max="2.5"
            step="0.01"
            value={settings.viewerLineHeight || (settings.viewerA4 ? 1.32 : 1.72)}
            onChange={(event) => onChange({ ...settings, viewerLineHeight: Number(event.target.value) })}
          />
          <output htmlFor="viewer-spacing">
            {settings.viewerLineHeight ? settings.viewerLineHeight.toFixed(2) : 'Auto'}
          </output>
          <button
            type="button"
            aria-label="Reset viewer line spacing"
            disabled={!settings.viewerLineHeight}
            onClick={() => onChange({ ...settings, viewerLineHeight: 0 })}
          >
            Reset
          </button>
        </div>
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.viewerA4LineNumbers}
          onChange={(event) => onChange({ ...settings, viewerA4LineNumbers: event.target.checked })}
        />
        <span>Show line numbers in A4 view</span>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.viewerJustified}
          onChange={(event) => onChange({ ...settings, viewerJustified: event.target.checked })}
        />
        <span>Justify viewer paragraphs</span>
      </label>
      <div className="field viewer-width-field">
        <label htmlFor="viewer-width">Rendered width</label>
        <div>
          <input
            id="viewer-width"
            type="range"
            min={MIN_VIEWER_WIDTH}
            max={MAX_VIEWER_WIDTH}
            step={5}
            value={settings.viewerWidth || MAX_VIEWER_WIDTH}
            disabled={settings.viewerWidth === 0}
            aria-valuetext={settings.viewerWidth === 0 ? 'Fit pane' : `${settings.viewerWidth}% of the default width`}
            onChange={(event) => onChange({ ...settings, viewerWidth: Number(event.target.value) })}
          />
          <output htmlFor="viewer-width">{settings.viewerWidth === 0 ? 'Fit' : `${settings.viewerWidth}%`}</output>
          <button
            type="button"
            aria-label="Reset rendered width"
            disabled={settings.viewerWidth === 100}
            onClick={() => onChange({ ...settings, viewerWidth: 100 })}
          >
            Reset
          </button>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.viewerWidth === 0}
            onChange={(event) => onChange({ ...settings, viewerWidth: event.target.checked ? 0 : 100 })}
          />
          <span>Fit the pane width</span>
        </label>
      </div>
      <div className="section-label identity-label">
        <span>Local identity</span>
      </div>
      <label className="field">
        <span>Display name</span>
        <input
          value={settings.profile.displayName}
          onChange={(event) =>
            onChange({ ...settings, profile: { ...settings.profile, displayName: event.target.value } })
          }
        />
      </label>
      <label className="field">
        <span>Git email</span>
        <input
          type="email"
          value={settings.profile.email ?? ''}
          onChange={(event) => onChange({ ...settings, profile: { ...settings.profile, email: event.target.value } })}
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.autosave}
          onChange={(event) => onChange({ ...settings, autosave: event.target.checked })}
        />
        <span>Autosave documents</span>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.reloadExternalChanges}
          onChange={(event) => onChange({ ...settings, reloadExternalChanges: event.target.checked })}
        />
        <span>Reload the open file when another app changes it</span>
      </label>
      {agentFolder && (
        <>
          <label className="check">
            <input
              type="checkbox"
              disabled={!agentFolder.id}
              checked={allowedAgentFolders.some(({ id }) => id === agentFolder.id)}
              onChange={(event) => {
                if (agentFolder.id)
                  onAgentConsentChange({ id: agentFolder.id, name: agentFolder.name }, event.target.checked);
              }}
            />
            <span>Let AI agents talk to this tab for {agentFolder.name}</span>
          </label>
          <p className="microcopy">
            {agentFolder.id
              ? 'Agents in this folder can read the current document name and selection, and ask Markroot to open, save or export documents.'
              : 'Folder identity unavailable. Reopen the folder to try again.'}
          </p>
          <button type="button" onClick={onAddAgentInstructions}>
            Add agent instructions to this folder
          </button>
        </>
      )}
      {allowedAgentFolders.length > 0 && (
        <div className="agent-folder-list">
          <span>Folders allowed to use the agent channel</span>
          <ul>
            {projectLabels(allowedAgentFolders).map(({ project: folder, hint }) => {
              const label = folder.id === agentFolder?.id ? `${agentFolder.name} (open)` : folder.name;
              const name = hint ? `${label} (${hint})` : label;
              return (
                <li key={folder.id}>
                  <span>{name}</span>
                  <button
                    type="button"
                    aria-label={`Revoke agent access for ${name}`}
                    onClick={() => onAgentConsentChange(folder, false)}
                  >
                    Revoke
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {agentInbox}
      <label className="check">
        <input
          type="checkbox"
          checked={settings.aiCommitSuggestions}
          onChange={(event) => onAiCommitSuggestionsChange(event.target.checked)}
        />
        <span>Generate commit messages with Chrome on-device AI</span>
      </label>
      {settings.aiCommitSuggestions && aiModelSetup && <AiModelSetupStatus state={aiModelSetup} />}
      <p className="microcopy">
        Enabling this option requests the Gemini Nano download from Chrome. The browser manages it outside this tab’s
        normal Network requests; inspect <code>chrome://on-device-internals</code> for model status. Only candidate Git
        diffs are passed to the model, with no cloud fallback.
      </p>
      {onAiVoiceCommentsChange && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={settings.aiVoiceComments}
              onChange={(event) => onAiVoiceCommentsChange(event.target.checked)}
            />
            <span>Dictate comments with Chrome on-device AI (prototype)</span>
          </label>
          {settings.aiVoiceComments && voiceModelSetup && <AiModelSetupStatus state={voiceModelSetup} />}
          <p className="microcopy">
            Optional prototype using Chrome’s local Gemini Nano audio input to transcribe short review comments.
            Requires Prompt API multimodal audio support and a compatible GPU in Chrome; audio stays on this device with
            no cloud fallback. Tap or hold <code>Alt+V</code> (<code>⌥V</code> on macOS) to dictate hands-free while
            selecting text, and press <code>Esc</code> to cancel.
          </p>
        </>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={settings.allowRemoteResources}
          onChange={(event) => onChange({ ...settings, allowRemoteResources: event.target.checked })}
        />
        <span>Allow remote preview resources</span>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.resolveRemoteCitations}
          onChange={(event) => onChange({ ...settings, resolveRemoteCitations: event.target.checked })}
        />
        <span>Look up @doi: and @arxiv: citations</span>
      </label>
      <p className="microcopy">
        Citations such as <code>[@doi:10.1126/science.abn6697]</code> that are not in your .bib files are fetched from
        doi.org. Only the identifier is sent; up to 1,000 entries are kept in this browser, never in your folder.
      </p>
      <OfflineSettings />
      <p className="microcopy">Preferences and your local identity are stored only in this browser.</p>
      <footer className="settings-build">
        <AgentGuideLink />
        <BuildInfo full />
      </footer>
    </div>
  );
});

function AiModelSetupStatus({ state }: { state: AiModelSetupState }) {
  const loaded = state.loaded === undefined ? undefined : Math.max(0, Math.min(1, state.loaded));
  const working = state.phase === 'checking' || state.phase === 'downloading';
  return (
    <div
      className={`ai-model-status ${state.phase}`}
      role={state.phase === 'unavailable' ? 'alert' : 'status'}
      aria-live={state.phase === 'unavailable' ? 'assertive' : 'polite'}
    >
      <div>
        {working ? (
          <RefreshCw className="spin" size={14} />
        ) : state.phase === 'ready' ? (
          <Check size={14} />
        ) : (
          <X size={14} />
        )}
        <strong>
          {state.phase === 'ready'
            ? 'Model ready'
            : state.phase === 'unavailable'
              ? 'Model unavailable'
              : state.phase === 'downloading'
                ? 'Preparing model'
                : 'Checking support'}
        </strong>
        {loaded !== undefined && loaded > 0 && <span>{Math.round(loaded * 100)}%</span>}
      </div>
      {state.phase === 'downloading' && (
        <div
          className={`ai-model-progress ${loaded === undefined || loaded === 0 ? 'indeterminate' : ''}`}
          role="progressbar"
          aria-label="Chrome on-device AI model download"
          aria-valuemin={0}
          aria-valuemax={100}
          {...(loaded !== undefined && loaded > 0 ? { 'aria-valuenow': Math.round(loaded * 100) } : {})}
        >
          <span style={loaded !== undefined && loaded > 0 ? { width: `${Math.round(loaded * 100)}%` } : undefined} />
        </div>
      )}
      <p>{state.message}</p>
    </div>
  );
}

function boundedFontSize(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(12, Math.min(28, Math.round(parsed))) : fallback;
}
