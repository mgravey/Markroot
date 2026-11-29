import { memo, type ReactNode } from 'react';
import { AgentGuideLink } from '../components/AgentGuideLink.js';
import { BuildInfo } from '../components/BuildInfo.js';
import { OfflineSettings } from '../components/OfflineSettings.js';
import { Check, Moon, RefreshCw, Sun, X } from 'lucide-react';
import { MAX_VIEWER_WIDTH, MIN_VIEWER_WIDTH, type MarkrootSettings } from '@markroot/settings';

export interface AiModelSetupState {
  readonly phase: 'checking' | 'downloading' | 'ready' | 'unavailable';
  readonly message: string;
  readonly loaded?: number;
}

export const SettingsPanel = memo(function SettingsPanel({
  settings,
  aiModelSetup,
  onChange,
  onAiCommitSuggestionsChange,
  agentInbox,
}: {
  settings: MarkrootSettings;
  aiModelSetup: AiModelSetupState | undefined;
  onChange(settings: MarkrootSettings): void;
  onAiCommitSuggestionsChange(enabled: boolean): void;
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
      </div>
      <p className="microcopy">
        Sizes scale each writing surface proportionally, including spacing and padding. They are display-only and never
        change exported document typography.
      </p>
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
      <label className="check">
        <input
          type="checkbox"
          checked={settings.agentChannel}
          onChange={(event) => onChange({ ...settings, agentChannel: event.target.checked })}
        />
        <span>
          Let AI agents talk to this tab through <code>.markroot/agent/</code> (see the agent guide)
        </span>
      </label>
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
