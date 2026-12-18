import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AlignJustify,
  BarChart3,
  BookOpen,
  CircleAlert,
  CircleDot,
  PanelLeftClose,
  PanelLeftOpen,
  Columns2,
  Download,
  FileCode2,
  ExternalLink,
  Files,
  GitBranch,
  GitCompare,
  GitFork,
  ListTree,
  MessageSquare,
  MousePointer2,
  PanelRight,
  RefreshCw,
  Save,
  Search,
  Settings2,
  X,
} from 'lucide-react';
import { isAbortError, type SourceRange, type WorkspacePath } from '@markroot/core';
import {
  documentBlockAt,
  searchDocument,
  type DocumentBlock,
  type DocumentSession,
  type DocumentSnapshot,
} from '@markroot/document';
import { mapReviewCompareOffset, mapReviewCurrentOffset, type ReviewDraft } from '@markroot/review';
import { defaultSettings, savePendingSession, saveSettings, type MarkrootSettings } from '@markroot/settings';
import { SourceEditor } from './components/SourceEditor.js';
import { Preview } from './components/Preview.js';
import { decodeFragment } from './components/preview-utils.js';
import { ProjectSwitcher, RecentProjects } from './components/ProjectSwitcher.js';
import { WorkspaceTree } from './components/WorkspaceTree.js';
import { DocumentOutline } from './components/DocumentOutline.js';
import { PaneResizer } from './components/PaneResizer.js';
import { PaneErrorBoundary } from './components/PaneErrorBoundary.js';
import { UnsupportedBrowser, unsupportedReason } from './components/UnsupportedBrowser.js';
import { ExampleBar } from './example/ExampleBar.js';
import { projectSuggestions, suggestionBranch } from './example/project.js';
import { applyUpdate, useOfflineState } from './offline.js';
import { BrandMark } from './components/BrandMark.js';
import { blockProgress } from './components/scroll-sync.js';
import { detachedViewerTitle, prepareDetachedViewerDocument } from './detached-viewer.js';
import { PairedPointerStore } from './hooks/pointer-store.js';
import { ScrollStore, useScrollState, type ScrollState } from './hooks/scroll-store.js';
import { useEvent } from './hooks/useEvent.js';
import { useSystemDark } from './hooks/useSystemDark.js';
import { usePreviewRender } from './hooks/usePreviewRender.js';
import { useExport } from './hooks/useExport.js';
import { useResolvedCitations } from './hooks/useResolvedCitations.js';
import { AgentGuideLink, agentGuideUrl } from './components/AgentGuideLink.js';
import { useAgentChannel } from './hooks/useAgentChannel.js';
import { useAgentActivationPrompt } from './hooks/useAgentActivationPrompt.js';
import { useAgentConsent } from './hooks/useAgentConsent.js';
import {
  agentRequestNotice,
  agentSelection as agentSelectionOf,
  agentStateTool,
  agentTabState,
  createAgentTools,
} from './agent-tools.js';
import type { AgentChannel } from './agent-channel.js';
import { AgentInbox, type AgentInboxContext } from './agent-inbox.js';
import { AgentActivationDialog, AgentInboxList, AgentRequestDialog } from './components/AgentInboxControls.js';
import { useWebMcpTools } from './hooks/useWebMcpTools.js';
import { BuildInfo } from './components/BuildInfo.js';
import { useDocumentStatistics } from './hooks/useDocumentStatistics.js';
import { useAiCommit } from './hooks/useAiCommit.js';
import { isVoiceShortcutKey, useVoiceComment, voiceShortcutHint } from './hooks/useVoiceComment.js';
import { useGitRepository } from './hooks/useGitRepository.js';
import { useComments } from './hooks/useComments.js';
import { useWorkspaceDocuments } from './hooks/useWorkspaceDocuments.js';
import { useDocumentSave } from './hooks/useDocumentSave.js';
import { useExternalChanges } from './hooks/useExternalChanges.js';
import { usePaneNavigation } from './hooks/usePaneNavigation.js';
import { useReview } from './hooks/useReview.js';
import { useDocumentHistory, isHistoryShortcut } from './hooks/useDocumentHistory.js';
import { useHistoryPreview } from './hooks/useHistoryPreview.js';

const VisualEditor = lazy(() =>
  import('./components/VisualEditor.js').then((module) => ({ default: module.VisualEditor })),
);
const CommitProposalDialog = lazy(() =>
  import('./components/CommitProposalDialog.js').then((module) => ({ default: module.CommitProposalDialog })),
);
const GitPanel = lazy(() => import('./panels/GitPanel.js').then((module) => ({ default: module.GitPanel })));
const HistoryPanel = lazy(() =>
  import('./panels/HistoryPanel.js').then((module) => ({ default: module.HistoryPanel })),
);
const ExportPanel = lazy(() => import('./panels/ExportPanel.js').then((module) => ({ default: module.ExportPanel })));
const ReviewPanel = lazy(() => import('./panels/ReviewPanel.js').then((module) => ({ default: module.ReviewPanel })));
const CitationsPanel = lazy(() =>
  import('./panels/CitationsPanel.js').then((module) => ({ default: module.CitationsPanel })),
);
const CommentsPanel = lazy(() =>
  import('./panels/CommentsPanel.js').then((module) => ({ default: module.CommentsPanel })),
);
const SettingsPanel = lazy(() =>
  import('./panels/SettingsPanel.js').then((module) => ({ default: module.SettingsPanel })),
);
const StatisticsPanel = lazy(() =>
  import('./panels/StatisticsPanel.js').then((module) => ({ default: module.StatisticsPanel })),
);

type Inspector =
  'statistics' | 'history' | 'git' | 'review' | 'comments' | 'citations' | 'export' | 'settings' | undefined;
type RightMode = 'visual' | 'preview';
const EMPTY_WARNINGS: readonly string[] = [];
const INITIAL_POSITION: SourceRange = { from: 0, to: 0 };
const RELOAD_NOTICE_MS = 5000;

export function App() {
  // A new component tree gives each example its own editor, drafts, Git state and undo history.
  const [exampleSession, setExampleSession] = useState(() =>
    new URLSearchParams(window.location.search).has('example') ? 1 : 0,
  );
  const example = exampleSession !== 0;
  const changeMode = (open: boolean) => {
    const url = new URL(window.location.href);
    url.searchParams.delete('example');
    if (open) url.search += url.search ? '&example' : '?example';
    window.history.replaceState(window.history.state, '', url);
    setExampleSession(open ? exampleSession + 1 : 0);
  };
  const unsupported = unsupportedReason(window);
  if (unsupported && (!example || unsupported === 'insecure-context'))
    return <UnsupportedBrowser reason={unsupported} onExample={() => changeMode(true)} />;
  return <WorkspaceApp key={exampleSession} example={example} changeMode={changeMode} />;
}

function WorkspaceApp({ example, changeMode }: { example: boolean; changeMode(open: boolean): void }) {
  const [settings, setSettings] = useState<MarkrootSettings>(defaultSettings);
  const [rightMode, setRightMode] = useState<RightMode>('preview');
  const [inspector, setInspector] = useState<Inspector>();
  const offline = useOfflineState();
  const [includeCaptions, setIncludeCaptions] = useState(true);
  const [search, setSearch] = useState('');
  const [regularExpression, setRegularExpression] = useState(false);
  const [matchCursor, setMatchCursor] = useState(-1);
  const [findOpen, setFindOpen] = useState(false);
  const [lineInput, setLineInput] = useState('');
  const [goToLine, setGoToLine] = useState<number>();
  // An explicit caret at offset zero is a valid comment target. An unopened selection isn't.
  const [selectedRange, setSelection] = useState<SourceRange>();
  const selection = selectedRange ?? INITIAL_POSITION;
  const [commentFocusRequest, setCommentFocusRequest] = useState(0);
  const [threadRevealRequest, setThreadRevealRequest] = useState(0);
  const [agentSelection, setAgentSelection] = useState<SourceRange>();
  const [sourceCursorTarget, setSourceCursorTarget] = useState<number>();
  const [sourceSelectionTarget, setSourceSelectionTarget] = useState<SourceRange>();
  const [notice, setNotice] = useState<string | { reloaded: WorkspacePath; version: string }>();
  const [agentDraft, setAgentDraft] = useState<{
    context: AgentInboxContext;
    channel: AgentChannel;
    portal?: HTMLElement;
  }>();
  const [trackChangesOpen, setTrackChangesOpen] = useState(false);
  // Identifies the open document; bumped only when a different file or folder replaces it.
  // Identifies the open folder; a slower folder connection never overwrites a newer one.
  const [citationQuery, setCitationQuery] = useState('');
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [previewAnchor, setPreviewAnchor] = useState<Readonly<{ id: string; request: number }>>();
  const [detachedViewerRoot, setDetachedViewerRoot] = useState<HTMLElement>();
  const [pairedPointerEnabled, setPairedPointerEnabled] = useState(false);
  const snapshotRef = useRef<DocumentSnapshot | undefined>(undefined);
  const settingsRef = useRef(settings);
  const workspacePane = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const commentDraftRange = useRef<SourceRange | undefined>(undefined);
  const voiceDraftPrefix = useRef('');
  const voiceHoldStart = useRef<number | undefined>(undefined);
  const detachedViewerWindow = useRef<Window | undefined>(undefined);
  const scroll = useMemo(() => new ScrollStore(), []);
  const pointerStore = useMemo(() => new PairedPointerStore(), []);
  const lineInputId = useId();
  const reportError = useCallback((error: unknown) => {
    if (!isAbortError(error)) setNotice(errorMessage(error));
  }, []);
  const {
    workspace,
    rootName,
    entries,
    session,
    snapshot,
    fileVersion,
    setFileVersion,
    activeSession,
    documentRequest,
    fileVersionRef,
    workspaceIdRef,
    citations: projectCitations,
    recentProjects,
    unavailableProject,
    selectProject,
    removeProject,
    renameProject,
    chooseFolder,
    openFile,
    openWorkspaceLink,
    pendingWorkspace,
    loadCitations,
    refreshWorkspace,
    addAgentInstructions,
  } = useWorkspaceDocuments({
    example,
    comments: () => commentState,
    repository: () => repo,
    settingsRef,
    setSettings,
    updateSettings: useEvent((next: MarkrootSettings) => updateSettings(next)),
    setNotice,
    reportError,
    saveBeforeSwitch: useEvent(() => saveDocument()),
    onDocumentLoading: useEvent(() => {
      resetCommentSelection();
      documentHistory.flush();
      historyPreview.close();
      resetReview();
    }),
    onFolderReset: useEvent(() => {
      resetCommentSelection();
      setAgentDraft(undefined);
      documentHistory.flush();
      historyPreview.close();
      closeCommitDialog(false);
      resetReview('folder');
      setInspector((open) => (open === 'review' ? undefined : open));
      setTrackChangesOpen(false);
      setOutlineOpen(false);
      setPreviewAnchor(undefined);
      setSourceCursorTarget(undefined);
      setAgentSelection(undefined);
      setSelection(undefined);
      scroll.set({ target: undefined, progress: 0, origin: 'command', alignment: 'reveal' });
      reattachViewer();
    }),
    onDocumentOpened: useEvent(
      (path: WorkspacePath, base: string | undefined, firstBlock: string | undefined, fragment?: string) => {
        setSelection(undefined);
        setAgentSelection(undefined);
        setGitBase(base === undefined ? undefined : { path, source: base });
        setTrackChangesOpen(false);
        resetReview();
        scroll.set({ target: firstBlock, progress: 0, origin: 'command', alignment: 'reveal' });
        setSourceCursorTarget(undefined);
        setActiveCommentId(undefined);
        setOutlineOpen(false);
        setPreviewAnchor((current) =>
          fragment ? { id: decodeFragment(fragment), request: (current?.request ?? 0) + 1 } : undefined,
        );
      },
    ),
  });
  const resolvedCitations = useResolvedCitations({
    source: snapshot?.source,
    local: projectCitations,
    enabled: settings.resolveRemoteCitations,
    setNotice,
  });
  const citations = resolvedCitations.citations;
  const documentHistory = useDocumentHistory({
    session,
    workspaceId: workspaceIdRef.current,
    setNotice,
    onNavigate: useEvent((position: number) => {
      setSourceCursorTarget(undefined);
      window.setTimeout(() => setSourceCursorTarget(position), 0);
      setSelection({ from: position, to: position });
      const block = session ? documentBlockAt(session.snapshot().blocks, position) : undefined;
      scroll.set({ target: block?.id, progress: 0, origin: 'command', alignment: 'reveal' });
    }),
  });
  const historyPreview = useHistoryPreview(documentHistory.tree, snapshot);
  const historyCommand = useEvent((action: 'undo' | 'redo' | 'previous' | 'next' | 'checkout', id?: string) => {
    if (review || commentWriteBusy.current) return false;
    historyPreview.close();
    return documentHistory.command(action, id);
  });
  const reloadCommentsEvent = useEvent(() => commentState.reload());
  const repo = useGitRepository({
    openPath: snapshot?.path,
    dirty: snapshot?.dirty ?? false,
    profile: settings.profile,
    reloadComments: reloadCommentsEvent,
    setNotice,
    reportError,
  });
  const { git, gitStatus, gitBase, setGitBase } = repo;
  const saveDocumentEvent = useEvent(() => saveDocument());
  const applyReviewedSource = useEvent((source: string, origin: 'review') => applySource(source, origin));
  const showReview = useEvent(() => {
    historyPreview.close();
    setRightMode('preview');
    setInspector('review');
  });
  const hideInspector = useCallback(() => setInspector(undefined), []);
  const reviewState = useReview({
    projectChanges: example ? projectSuggestions : undefined,
    git,
    workspace,
    snapshot,
    getSnapshot: () => activeSession.current?.snapshot(),
    scroll,
    setSelection,
    setSourceCursorTarget,
    applySource: applyReviewedSource,
    setNotice,
    reportError,
    onOpened: showReview,
    onApplied: hideInspector,
  });
  const {
    review,
    presentation: reviewPresentation,
    presentedSnapshot: reviewPresentedSnapshot,
    previewSnapshot: reviewPreviewSnapshot,
    trackChanges: reviewTrackChanges,
    activeTrackChange,
    activeSourceTrackChange,
    renderedChanges: renderedReviewChanges,
    renderedDecisions: renderedReviewDecisions,
    reset: resetReview,
    select: selectReviewChange,
  } = reviewState;
  const presentedSnapshot = historyPreview.snapshot ?? reviewPresentedSnapshot;
  const statistics = useDocumentStatistics(presentedSnapshot, selection, citations, includeCaptions);
  const previewSnapshot = historyPreview.snapshot ?? reviewPreviewSnapshot ?? presentedSnapshot;
  const comparisonBaseSource = historyPreview.active
    ? historyPreview.base
    : (reviewPresentation?.base ?? (gitBase?.path === presentedSnapshot?.path ? gitBase?.source : undefined));
  const renderedComparisonBaseSource = review?.base ?? comparisonBaseSource;
  const trackedChangesVisible = historyPreview.active || Boolean(review) || trackChangesOpen;
  const trackChangesUnavailable =
    Boolean(review) ||
    (!trackChangesOpen && (gitBase?.path !== snapshot?.path || gitBase?.source === snapshot?.source));
  const commentState = useComments({
    workspace,
    workspaceId: workspaceIdRef.current,
    session,
    snapshot,
    selection: selectedRange,
    reviewing: Boolean(review) || historyPreview.active,
    git,
    profile: settings.profile,
    saveDocument: saveDocumentEvent,
    setNotice,
    reportError,
    onCommentsWritten: repo.refreshStatus,
  });
  const {
    store: commentStore,
    located: comments,
    activeId: activeCommentId,
    setActiveId: setActiveCommentId,
    writeBusy: commentWriteBusy,
  } = commentState;
  const saveDocument = useDocumentSave({
    workspace,
    session,
    activeSession,
    git,
    commentState,
    documentRequest,
    fileVersionRef,
    pendingWorkspace: example ? undefined : pendingWorkspace(),
    setFileVersion,
    setNotice,
    reportError,
    onCitationsChanged: loadCitations,
    refreshStatus: repo.refreshStatus,
  });
  const matches = useMemo(
    () => (presentedSnapshot ? searchDocument(presentedSnapshot, search, { regularExpression }) : []),
    [presentedSnapshot, search, regularExpression],
  );
  const currentLine = useMemo(
    () => (presentedSnapshot ? lineAt(presentedSnapshot.source, selection.from) : 1),
    [presentedSnapshot, selection.from],
  );
  const workspacePaths = useMemo(() => entries.map((entry) => entry.path), [entries]);
  const systemDark = useSystemDark();
  const dark = settings.theme === 'dark' || (settings.theme === 'system' && systemDark);
  snapshotRef.current = presentedSnapshot;
  settingsRef.current = settings;
  useEffect(() => {
    pointerStore.clear();
  }, [pointerStore, presentedSnapshot?.path]);

  const { selectSource, navigateFromRight, selectFromRight, navigateFromSourceScroll, navigateOutline } =
    usePaneNavigation({
      snapshot: presentedSnapshot,
      review,
      reviewPreviewSnapshot,
      scroll,
      pointerStore,
      setSelection,
      setSourceCursorTarget,
      setSourceSelectionTarget,
      setRightMode,
      setPreviewAnchor,
    });
  const commentsInteractive = inspector === 'comments' && Boolean(session) && !review && !historyPreview.active;
  const syncCommentDraftOnOpen = useEvent(() => {
    if (commentState.body.trim() && selection.to > selection.from && !commentDraftRange.current) {
      commentDraftRange.current = selection;
    }
  });
  useEffect(() => {
    if (commentsInteractive) syncCommentDraftOnOpen();
  }, [commentsInteractive, syncCommentDraftOnOpen]);
  useEffect(() => {
    commentDraftRange.current = undefined;
  }, [snapshot?.path, snapshot?.source]);
  const setCommentBody = useEvent((next: string) => {
    commentState.setBody(next);
    if (!next.trim()) {
      commentDraftRange.current = undefined;
    } else if (selection.to > selection.from) {
      commentDraftRange.current = selection;
    }
  });
  const handleCommentSelection = useEvent((range: SourceRange) => {
    if (!commentsInteractive) return;
    // Placing or adjusting a caret must never post a draft.
    if (range.from === range.to) {
      commentDraftRange.current = undefined;
      return;
    }
    const draftBody = commentState.body;
    const previousRange = commentDraftRange.current;
    if (
      draftBody.trim() &&
      previousRange &&
      previousRange.to > previousRange.from &&
      (previousRange.from !== range.from || previousRange.to !== range.to) &&
      !commentWriteBusy.current
    ) {
      commentDraftRange.current = undefined;
      void commentState.add({ range: previousRange, body: draftBody }).catch(reportError);
    } else if (draftBody.trim() && !commentWriteBusy.current) {
      commentDraftRange.current = range;
    } else if (!draftBody.trim()) {
      commentDraftRange.current = undefined;
    }
    if (detachedViewerRoot) window.focus();
    setCommentFocusRequest((current) => current + 1);
  });
  const selectPreview = useEvent((range: SourceRange) => {
    selectFromRight(range);
    handleCommentSelection(range);
    if (commentsInteractive && range.from === range.to) {
      if (detachedViewerRoot) window.focus();
      setCommentFocusRequest((current) => current + 1);
    }
  });
  const completeSourceSelection = useEvent((range: SourceRange) => {
    setSelection((current) => (current?.from === range.from && current.to === range.to ? current : range));
    handleCommentSelection(range);
  });
  const { rendered, renderedAnimatedSvgs, renderedSnapshot, renderedCurrent, renderedBaseHtml } = usePreviewRender({
    previewSnapshot,
    workspace,
    workspacePaths,
    citations,
    citationStatuses: resolvedCitations.statuses,
    allowRemoteResources: settings.allowRemoteResources,
    dark,
    baseSource: trackedChangesVisible ? renderedComparisonBaseSource : undefined,
    reportError,
  });
  const refreshWorkspaceInBackground = useEvent(() => {
    void refreshWorkspace().catch(reportError);
  });
  const exports = useExport({
    snapshot,
    workspace,
    workspacePaths,
    justified: settings.viewerJustified,
    extraBibliography: resolvedCitations.bibtex,
    setNotice,
    onWorkspaceChanged: refreshWorkspaceInBackground,
  });

  useEffect(
    () => () => {
      detachedViewerWindow.current?.close();
    },
    [],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    if (detachedViewerRoot) detachedViewerRoot.ownerDocument.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }, [dark, detachedViewerRoot]);

  useEffect(() => {
    if (detachedViewerRoot) detachedViewerRoot.ownerDocument.title = detachedViewerTitle(snapshot?.path);
  }, [detachedViewerRoot, snapshot?.path]);

  useEffect(() => {
    if (!settings.autosave || !snapshot?.dirty || commentState.busy) return;
    const timer = window.setTimeout(() => {
      void saveDocument().catch(reportError);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [settings.autosave, snapshot, workspace, fileVersion, commentState.busy, saveDocument, reportError]);

  useEffect(() => {
    if (example || !snapshot?.dirty || rootName === 'No folder open') return;
    const timer = window.setTimeout(() => {
      void savePendingSession({
        workspaceName: rootName,
        ...(workspaceIdRef.current ? { workspaceId: workspaceIdRef.current } : {}),
        path: snapshot.path,
        source: snapshot.source,
        ...(fileVersion ? { baseVersion: fileVersion } : {}),
        updatedAt: new Date().toISOString(),
      }).catch(() => setNotice('Could not keep a browser-local recovery copy of unsaved edits.'));
    }, 500);
    return () => window.clearTimeout(timer);
  }, [example, snapshot, rootName, fileVersion, workspaceIdRef]);

  const temporaryChanges =
    example && (gitStatus.some((entry) => entry.state !== 'unmodified') || repo.history.length > 1);
  useEffect(() => {
    if (!snapshot?.dirty && !temporaryChanges) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [snapshot?.dirty, temporaryChanges]);

  const externalChanges = useExternalChanges({
    workspace,
    session,
    fileVersion,
    fileVersionRef,
    setFileVersion,
    autoReload: settings.reloadExternalChanges,
    paused: example || Boolean(review) || historyPreview.active || commentState.busy,
    setNotice,
    onReload: (reloaded, version) => setNotice({ reloaded, version }),
  });

  const visible = usePageVisible();
  const isReload = typeof notice === 'object';
  useEffect(() => {
    if (!isReload || !visible) return;
    const timer = window.setTimeout(() => {
      setNotice((current) => (current === notice ? undefined : current));
    }, RELOAD_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice, isReload, visible]);

  const conflict = externalChanges.conflict?.path === snapshot?.path ? externalChanges.conflict : undefined;
  const openComments = comments?.threads.filter((thread) => thread.status === 'open').length ?? 0;
  const agentState = useMemo(
    () =>
      agentTabState({
        project: rootName,
        snapshot,
        selection,
        visible,
        version: externalChanges.loadedVersion,
        externalChange: conflict ? 'conflict' : null,
        diagnostics:
          rendered &&
          renderedCurrent &&
          renderedSnapshot?.path === snapshot?.path &&
          renderedSnapshot?.source === snapshot?.source
            ? { unresolvedCitations: rendered.unresolvedCitations, warnings: rendered.warnings }
            : undefined,
        openComments,
        review: reviewState.reviewProgress,
        lastReview: reviewState.lastReview,
      }),
    [
      rootName,
      snapshot,
      selection,
      visible,
      externalChanges.loadedVersion,
      conflict,
      rendered,
      renderedCurrent,
      renderedSnapshot,
      openComments,
      reviewState.reviewProgress,
      reviewState.lastReview,
    ],
  );
  const getAgentCheckState = useEvent((expected: DocumentSession | undefined) => {
    if (activeSession.current !== expected) return;
    const live = expected?.snapshot();
    const current = agentState.document;
    if (
      current &&
      (live?.revision !== snapshot?.revision ||
        live?.dirty !== snapshot?.dirty ||
        fileVersionRef.current !== fileVersion)
    )
      return {
        state: { ...agentState, document: { ...current, rendered: false } },
        conflictVersion: conflict?.version,
      };
    return { state: agentState, conflictVersion: conflict?.version };
  });
  const inbox = useMemo(() => (workspace ? new AgentInbox(workspace) : undefined), [workspace]);
  const agentTools = createAgentTools({
    snapshot: () => activeSession.current?.snapshot(),
    documentPaths: () => workspacePaths,
    openFile: async (path) => {
      await openFile(path, undefined, 'agent');
      return activeSession.current?.snapshot();
    },
    goToLine: (line) => {
      setGoToLine(undefined);
      window.setTimeout(() => setGoToLine(line), 0);
    },
    selectRange: (range) => {
      historyPreview.close();
      resetReview();
      setGoToLine(undefined);
      setSourceCursorTarget(undefined);
      setSelection(range);
      setAgentSelection(range);
      const current = activeSession.current?.snapshot();
      const block = current && documentBlockAt(current.blocks, range.from);
      if (block)
        scroll.set({
          origin: 'command',
          alignment: 'reveal',
          target: block.id,
          progress: blockProgress(range.from, block),
        });
    },
    save: () => saveDocument(),
    exportDocument: (format, path) => exports.exportDocument(format, 'workspace', path),
    exportBusy: exports.isBusy,
    notify: (message) => setNotice(`AI agent: ${message}`),
    search: (query) => {
      setSearch(query);
      setFindOpen(true);
      const current = snapshotRef.current;
      return current ? searchDocument(current, query).length : 0;
    },
    checkDisk: externalChanges.checkNow,
    checkState: () => getAgentCheckState(session),
    comments: commentState,
    startReview: (branch, path) =>
      reviewState.startAgentReview(branch, path, async () => {
        const opened = await openFile(path);
        return opened !== undefined && opened === activeSession.current;
      }),
    inbox: () => inbox,
  });
  const agentConsent = useAgentConsent(reportError);
  const agentFolderId = workspace ? workspaceIdRef.current : undefined;
  const allowedAgentFolder = agentConsent.folders.find(({ id }) => id === agentFolderId);
  const agentActivation = useAgentActivationPrompt({
    enabled: Boolean(workspace && agentFolderId && agentConsent.loaded && !allowedAgentFolder),
    workspace,
  });
  const agent = useAgentChannel({
    enabled: Boolean(allowedAgentFolder),
    workspace,
    inbox,
    lockName: agentFolderId,
    state: agentState,
    tools: agentTools,
    onRequest: (tool, args) => {
      const message = agentRequestNotice(agentTools, tool, args);
      if (message) setNotice(message);
    },
    onError: reportError,
    guideUrl: agentGuideUrl(),
  });
  useWebMcpTools(
    [
      ...agentTools.filter((tool) => agent.active || !tool.requiresAgentChannel),
      agentStateTool(() => ({ ...agentState, inbox: agent.inbox.length })),
    ],
    Boolean(workspace) && !example,
    workspace,
  );
  const canAskAgent = agent.active && Boolean(snapshot) && !review && !historyPreview.active;
  const canAskAgentAboutSelection = canAskAgent && selection.to > selection.from;
  const askAgentAboutSelection = (portal?: HTMLElement) => {
    if (!agent.channel || !snapshot || !canAskAgentAboutSelection) return;
    setAgentDraft({
      channel: agent.channel,
      ...(portal ? { portal } : {}),
      context: {
        kind: 'selection',
        document: snapshot.path,
        selection: agentSelectionOf(snapshot.source, selection),
        threadId: null,
      },
    });
  };
  const sendThreadToAgent = (threadId: string) => {
    if (!agent.channel || !snapshot || !canAskAgent) return;
    const range = comments?.ranges.get(threadId);
    setAgentDraft({
      channel: agent.channel,
      context: {
        kind: 'thread',
        document: snapshot.path,
        selection: range ? agentSelectionOf(snapshot.source, range) : null,
        threadId,
      },
    });
  };
  const agentRequestDialog =
    agentDraft &&
    agentDraft.channel === agent.channel &&
    (!agentDraft.portal || agentDraft.portal === detachedViewerRoot?.ownerDocument.body) ? (
      <AgentRequestDialog
        context={agentDraft.context}
        onSend={(message) => agentDraft.channel.inbox.send(agentDraft.context, message)}
        onClose={() => setAgentDraft((current) => (current === agentDraft ? undefined : current))}
      />
    ) : null;

  useEffect(() => {
    if (!findOpen) return;
    const timer = window.setTimeout(() => searchInput.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [findOpen]);

  // Cmd/Ctrl+S and Cmd/Ctrl+F outside CodeMirror (which handles and prevents them itself), including the detached viewer.
  const handleShortcut = useEvent((event: KeyboardEvent) => {
    const historyAction = isHistoryShortcut(event);
    if (historyAction && historyCommand(historyAction)) {
      event.preventDefault();
      return;
    }
    if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (key === 's') {
      event.preventDefault();
      if (snapshotRef.current) void explicitSave().catch(reportError);
    } else if (key === 'f' && snapshotRef.current) {
      event.preventDefault();
      openFind();
    }
  });
  useEffect(() => {
    const targets = [window, detachedViewerRoot?.ownerDocument.defaultView].filter(
      (target): target is Window & typeof globalThis => Boolean(target),
    );
    targets.forEach((target) => target.addEventListener('keydown', handleShortcut));
    return () => targets.forEach((target) => target.removeEventListener('keydown', handleShortcut));
  }, [detachedViewerRoot, handleShortcut]);

  // Keeps the scroll target on a block of the shown document; reruns when the pane position changes.
  useEffect(() => {
    const ensureTarget = () => {
      const navigationSnapshot = reviewPreviewSnapshot ?? snapshot;
      const { target } = scroll.get();
      if (!navigationSnapshot || (target && navigationSnapshot.blocks.some((block) => block.id === target))) return;
      const navigationOffset = review ? mapReviewCurrentOffset(review, selection.from) : selection.from;
      const block =
        documentBlockAt(navigationSnapshot.blocks, navigationOffset) ??
        navigationSnapshot.blocks.find((candidate) => candidate.kind !== 'frontmatter');
      if (block) scroll.set({ target: block.id });
    };
    ensureTarget();
    return scroll.subscribe(ensureTarget);
  }, [snapshot, review, reviewPreviewSnapshot, selection.from, scroll]);

  const updateSettings = useCallback((next: MarkrootSettings) => {
    settingsRef.current = next;
    setSettings(next);
    void saveSettings(next).catch(() => setNotice('Could not save browser preferences.'));
  }, []);
  const openGitPanel = useCallback(() => setInspector('git'), []);
  const afterAiCommit = useEvent(() => {
    repo.setCommitMessage('');
    void repo.refresh().catch(reportError);
  });
  const {
    commitDialog,
    aiModelSetup,
    aiErrorNotice,
    setAiErrorNotice,
    updateAiCommitSuggestions,
    explicitSave,
    regenerateCommitProposal,
    acceptAiCommit,
    cancelAiCommit,
    closeCommitDialog,
    changeProposal,
  } = useAiCommit({
    git,
    settings,
    updateSettings,
    commentStore,
    saveDocument: saveDocumentEvent,
    setNotice,
    openGitPanel,
    onCommitted: afterAiCommit,
  });
  const selectedCommentText =
    snapshot && selection.to > selection.from ? snapshot.source.slice(selection.from, selection.to) : '';
  const updatePartialVoiceComment = useEvent((partial: string) => {
    const prefix = voiceDraftPrefix.current;
    setCommentBody(prefix ? `${prefix} ${partial}` : partial);
  });
  const appendVoiceComment = useEvent((transcript: string) => {
    const prefix = voiceDraftPrefix.current;
    voiceDraftPrefix.current = '';
    setCommentBody(prefix ? `${prefix} ${transcript}` : transcript);
    setCommentFocusRequest((current) => current + 1);
  });
  const restoreVoiceCommentDraft = useEvent(() => {
    setCommentBody(voiceDraftPrefix.current);
    voiceDraftPrefix.current = '';
  });
  const {
    voiceModelSetup,
    voiceState,
    updateAiVoiceComments,
    startRecording: startVoiceCommentRaw,
    stopAndTranscribe: stopVoiceComment,
    cancelVoice: cancelVoiceComment,
  } = useVoiceComment({
    settings,
    updateSettings,
    selectedText: selectedCommentText,
    warm: commentsInteractive,
    onPartial: updatePartialVoiceComment,
    onTranscript: appendVoiceComment,
    onCancel: restoreVoiceCommentDraft,
  });
  const startVoiceComment = useEvent(() => {
    voiceDraftPrefix.current = commentState.body.trim();
    void startVoiceCommentRaw();
  });
  // Cancel while callbacks still refer to the outgoing document, including any partial transcript.
  const resetCommentSelection = useEvent(() => {
    voiceHoldStart.current = undefined;
    cancelVoiceComment();
    commentDraftRange.current = undefined;
    setCommentFocusRequest(0);
  });
  useEffect(() => {
    if (!commentsInteractive) resetCommentSelection();
  }, [commentsInteractive, resetCommentSelection]);
  const voiceShortcut = useMemo(() => voiceShortcutHint(), []);
  const handleVoiceKeyDown = useEvent((event: KeyboardEvent) => {
    if (!settings.aiVoiceComments || !snapshotRef.current || review || historyPreview.active) return;
    if (event.key === 'Escape' && voiceState.phase !== 'idle') {
      event.preventDefault();
      voiceHoldStart.current = undefined;
      cancelVoiceComment();
      return;
    }
    if (!isVoiceShortcutKey(event)) return;
    event.preventDefault();
    if (event.repeat) return;
    if (voiceState.phase === 'idle') {
      if (inspector !== 'comments') setInspector('comments');
      voiceHoldStart.current = Date.now();
      startVoiceComment();
    } else if (voiceState.phase === 'recording') {
      voiceHoldStart.current = undefined;
      stopVoiceComment();
    } else if (voiceState.phase === 'starting') {
      voiceHoldStart.current = undefined;
      cancelVoiceComment();
    }
  });
  const handleVoiceKeyUp = useEvent((event: KeyboardEvent) => {
    const startedAt = voiceHoldStart.current;
    if (startedAt === undefined) return;
    if (event.code !== 'KeyV' && event.key.toLowerCase() !== 'v' && event.key !== 'Alt') return;
    voiceHoldStart.current = undefined;
    if (Date.now() - startedAt >= 350) stopVoiceComment();
  });
  const handleVoiceWindowBlur = useEvent(() => {
    if (voiceHoldStart.current !== undefined) stopVoiceComment();
    voiceHoldStart.current = undefined;
  });
  useEffect(() => {
    if (!settings.aiVoiceComments) return;
    const targets = [window, detachedViewerRoot?.ownerDocument.defaultView].filter(
      (target): target is Window & typeof globalThis => Boolean(target),
    );
    targets.forEach((target) => {
      target.addEventListener('keydown', handleVoiceKeyDown);
      target.addEventListener('keyup', handleVoiceKeyUp);
      target.addEventListener('blur', handleVoiceWindowBlur);
    });
    return () =>
      targets.forEach((target) => {
        target.removeEventListener('keydown', handleVoiceKeyDown);
        target.removeEventListener('keyup', handleVoiceKeyUp);
        target.removeEventListener('blur', handleVoiceWindowBlur);
      });
  }, [settings.aiVoiceComments, detachedViewerRoot, handleVoiceKeyDown, handleVoiceKeyUp, handleVoiceWindowBlur]);

  const copyWorkspacePath = useEvent(async (path: WorkspacePath) => {
    try {
      await copyText(path);
      setNotice(`Copied ${path}. It will paste relative to the open document.`);
    } catch {
      setNotice(`Could not copy ${path}.`);
    }
  });

  const applySource = useCallback(
    (source: string, origin: 'source' | 'visual' | 'comment' | 'review' = 'source') => {
      const current = session?.snapshot();
      if (session && current && source !== current.source) session.replace(source, origin);
    },
    [session],
  );

  const resizeLayout = useCallback(
    (
      patch: Pick<MarkrootSettings, 'filesPaneWidth'> | Pick<MarkrootSettings, 'sourcePaneRatio'>,
      finished: boolean,
    ) => {
      const next = { ...settingsRef.current, ...patch };
      settingsRef.current = next;
      setSettings(next);
      if (finished) void saveSettings(next).catch(() => setNotice('Could not save the workspace layout.'));
    },
    [],
  );
  const resizeFilesPane = useCallback(
    (value: number, finished: boolean) => resizeLayout({ filesPaneWidth: Math.round(value) }, finished),
    [resizeLayout],
  );
  const resizeSourcePane = useCallback(
    (value: number, finished: boolean) => resizeLayout({ sourcePaneRatio: value }, finished),
    [resizeLayout],
  );
  const workspacePaneWidth = useCallback(() => workspacePane.current?.clientWidth ?? 1, []);

  const applyVisualBlock = useCallback(
    (block: DocumentBlock, replacement: string) => {
      if (!session) return;
      const current = session.snapshot();
      const live = current.blocks.find((candidate) => candidate.id === block.id);
      if (!live) {
        setNotice('That block changed before the visual edit could be applied.');
        return;
      }
      session.apply({
        from: live.from,
        to: live.to,
        insert: replacement,
        origin: 'visual',
        baseRevision: current.revision,
      });
    },
    [session],
  );

  const checkoutBranch = useEvent(async (ref: string) => {
    if (!git) return;
    if (commentWriteBusy.current) {
      setNotice('Wait for the comment to finish saving.');
      return;
    }
    if (snapshot?.dirty) {
      setNotice('Save the open document before switching branches.');
      return;
    }
    try {
      const openPath = snapshot?.path;
      await git.checkout(ref);
      await refreshWorkspace();
      if (openPath) await openFile(openPath);
      setNotice(`Checked out ${ref}.`);
    } catch (error) {
      reportError(error);
    }
  });

  const mergeBranch = useEvent(async (ref: string) => {
    if (!git) return;
    if (commentWriteBusy.current) {
      setNotice('Wait for the comment to finish saving.');
      return;
    }
    if (snapshot?.dirty) {
      setNotice('Save the open document before merging.');
      return;
    }
    try {
      const preview = await git.previewMerge(ref);
      if (!preview.clean) {
        setNotice(`Merge needs manual conflict resolution: ${preview.error ?? 'conflict'}`);
        return;
      }
      if (!window.confirm(`Merge ${ref} into ${preview.ours}?`)) return;
      await git.merge(ref, settings.profile);
      await refreshWorkspace();
      if (snapshot?.path) await openFile(snapshot.path);
      setNotice(`Merged ${ref}.`);
    } catch (error) {
      reportError(error);
    }
  });

  const navigateComment = useEvent((threadId: string) => {
    if (!snapshot || !comments) return;
    setActiveCommentId(threadId);
    const range = comments.ranges.get(threadId);
    if (!range) return;
    const line = lineAt(snapshot.source, range.from);
    commentDraftRange.current = undefined;
    setSelection({ from: range.from, to: range.to });
    setLineInput(String(line));
    setGoToLine(undefined);
    setSourceCursorTarget(undefined);
    setSourceSelectionTarget({ ...range });
    pointerStore.setSelection({ origin: 'source', range });
    const block = documentBlockAt(snapshot.blocks, range.from);
    if (block)
      scroll.set({
        origin: 'command',
        alignment: 'reveal',
        progress: blockProgress(range.from, block),
        target: block.id,
      });
  });
  const activateComment = useEvent((id: string) => {
    setInspector('comments');
    setThreadRevealRequest((request) => request + 1);
    navigateComment(id);
  });

  function navigateMatch(direction: -1 | 1) {
    if (!snapshot || !matches.length) return;
    const nextIndex =
      matchCursor < 0
        ? direction > 0
          ? 0
          : matches.length - 1
        : (matchCursor + direction + matches.length) % matches.length;
    const match = matches[nextIndex]!;
    setMatchCursor(nextIndex);
    commentDraftRange.current = undefined;
    setSelection({ from: match.from, to: match.to });
    setGoToLine(undefined);
    window.setTimeout(() => setGoToLine(lineAt(snapshot.source, match.from)), 0);
    setSourceCursorTarget(undefined);
    window.setTimeout(() => setSourceCursorTarget(match.from), 0);
    if (match.blockId) scroll.set({ origin: 'command', alignment: 'reveal', progress: 0, target: match.blockId });
  }

  const toggleInspector = (next: Exclude<Inspector, undefined>) => {
    if (review && next !== 'review') resetReview();
    historyPreview.close();
    setInspector((current) => (current === next ? undefined : next));
    if (next === 'citations') void loadCitations();
    if (next === 'git') void repo.refresh().catch(reportError);
  };

  function closeInspector() {
    historyPreview.close();
    if (inspector === 'review') resetReview();
    setInspector(undefined);
  }

  const detachViewer = () => {
    const existing = detachedViewerWindow.current;
    if (existing && !existing.closed) {
      existing.focus();
      return;
    }
    const popup = window.open(
      '',
      'markroot-detached-viewer',
      'popup=yes,width=1000,height=820,resizable=yes,scrollbars=yes',
    );
    if (!popup) {
      setNotice('The viewer could not open. Allow pop-ups for Markroot and try again.');
      return;
    }
    const root = prepareDetachedViewerDocument(document, popup.document, snapshot?.path, dark);
    detachedViewerWindow.current = popup;
    setDetachedViewerRoot(root);
    scroll.set({ origin: 'command', alignment: 'reveal' });
    const handleClose = () => {
      if (detachedViewerWindow.current !== popup) return;
      detachedViewerWindow.current = undefined;
      setDetachedViewerRoot(undefined);
    };
    popup.addEventListener('beforeunload', handleClose, { once: true });
    popup.focus();
  };

  function reattachViewer() {
    const popup = detachedViewerWindow.current;
    detachedViewerWindow.current = undefined;
    setDetachedViewerRoot(undefined);
    scroll.set({ origin: 'command', alignment: 'reveal' });
    if (popup && !popup.closed) popup.close();
  }

  const handleViewerScroll = useCallback(
    (id: string, progress: number) => {
      setSourceCursorTarget(undefined);
      scroll.set({ origin: 'right', alignment: 'center', progress, target: id });
    },
    [scroll],
  );

  const saveFromEditor = useEvent(() => {
    void explicitSave().catch(reportError);
  });
  const openFind = useCallback(() => {
    setFindOpen(true);
    window.setTimeout(() => searchInput.current?.focus(), 0);
  }, []);
  const changeOutlineDepth = useEvent((outlineDepth: MarkrootSettings['outlineDepth']) =>
    updateSettings({ ...settingsRef.current, outlineDepth }),
  );
  const changeOutlineFigures = useEvent((outlineShowFigures: boolean) =>
    updateSettings({ ...settingsRef.current, outlineShowFigures }),
  );
  const changeOutlineTables = useEvent((outlineShowTables: boolean) =>
    updateSettings({ ...settingsRef.current, outlineShowTables }),
  );
  const closeOutline = useCallback(() => setOutlineOpen(false), []);
  const openWorkspaceFile = useEvent((path: WorkspacePath) => {
    void openFile(path).catch(reportError);
  });
  const copyPath = useEvent((path: WorkspacePath) => {
    void copyWorkspacePath(path);
  });
  const toggleTrackChanges = useCallback(() => setTrackChangesOpen((open) => !open), []);
  const trackChangesToggle = (
    <TrackChangesToggle
      reviewing={Boolean(review)}
      open={trackChangesOpen}
      visible={trackedChangesVisible}
      disabled={trackChangesUnavailable}
      onToggle={toggleTrackChanges}
    />
  );

  const viewerWidthStyle = { '--viewer-max-width': viewerMaxWidth(settings.viewerWidth) } as CSSProperties;
  const renderViewerContent = () =>
    presentedSnapshot ? (
      <PaneErrorBoundary
        label={rightMode === 'visual' && !review && !historyPreview.active ? 'Visual editor' : 'Rendered view'}
        resetKeys={[presentedSnapshot.path, rightMode, Boolean(review), historyPreview.active]}
      >
        <ScrollBound
          store={scroll}
          render={(position) =>
            rightMode === 'visual' && !review && !historyPreview.active ? (
              <Suspense fallback={null}>
                <VisualEditor
                  snapshot={presentedSnapshot}
                  activeBlock={position.target}
                  scrollTarget={position.origin === 'right' ? undefined : position.target}
                  scrollProgress={position.progress}
                  scrollAlignment={position.alignment}
                  fontFamily={settings.viewerFont}
                  fontSize={settings.viewerFontSize}
                  lineHeight={settings.viewerLineHeight}
                  justified={settings.viewerJustified}
                  onApply={applyVisualBlock}
                  onNavigate={navigateFromRight}
                  onScroll={handleViewerScroll}
                />
              </Suspense>
            ) : (
              <Preview
                html={rendered?.html ?? ''}
                objectUrls={rendered?.objectUrls ?? EMPTY_WARNINGS}
                animatedSvgs={renderedAnimatedSvgs}
                dark={dark}
                warnings={rendered?.warnings ?? EMPTY_WARNINGS}
                blocks={previewSnapshot?.blocks ?? presentedSnapshot.blocks}
                search={search}
                regularExpression={regularExpression}
                activeBlock={position.target}
                scrollTarget={position.origin === 'right' ? undefined : position.target}
                scrollProgress={position.progress}
                scrollAlignment={position.alignment}
                anchorTarget={renderedSnapshot === previewSnapshot ? previewAnchor : undefined}
                allowRemoteResources={settings.allowRemoteResources}
                fontFamily={settings.viewerFont}
                fontSize={settings.viewerA4 ? settings.viewerA4FontSize : settings.viewerFontSize}
                lineHeight={settings.viewerLineHeight}
                justified={settings.viewerJustified}
                paper={settings.viewerA4}
                paperZoom={settings.viewerA4Zoom}
                lineNumbers={settings.viewerA4LineNumbers}
                trackChangesBaseHtml={trackedChangesVisible ? renderedBaseHtml : undefined}
                activeTrackChange={activeTrackChange}
                reviewChanges={renderedReviewChanges}
                reviewDecisions={renderedReviewDecisions}
                comments={review || historyPreview.active ? undefined : comments}
                commenting={commentsInteractive}
                activeCommentId={review || historyPreview.active ? undefined : activeCommentId}
                onNavigate={navigateFromRight}
                documentPath={presentedSnapshot.path}
                onOpenWorkspaceLink={openWorkspaceLink}
                onSelect={selectPreview}
                onCommentActivate={activateComment}
                onScroll={handleViewerScroll}
                pointerStore={pointerStore}
                pairedPointerEnabled={pairedPointerEnabled}
                mapSourceToPreviewOffset={review ? (offset) => mapReviewCurrentOffset(review, offset) : undefined}
                mapPreviewToSourceOffset={review ? (offset) => mapReviewCompareOffset(review, offset) : undefined}
              />
            )
          }
        />
      </PaneErrorBoundary>
    ) : null;

  const switchRightMode = (mode: RightMode) => {
    scroll.set({ origin: 'command', alignment: 'reveal' });
    setRightMode(mode);
  };
  const sourceHidden = settings.sourceHidden && !detachedViewerRoot;
  const sourceToggle = (
    <button
      className="viewer-option"
      title={sourceHidden ? 'Show source' : 'Hide source'}
      aria-label={sourceHidden ? 'Show source' : 'Hide source'}
      onClick={() => updateSettings({ ...settings, sourceHidden: !sourceHidden })}
    >
      {sourceHidden ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
    </button>
  );
  const viewerToolbar = (detached: boolean) => (
    <div className="pane-title viewer-toolbar">
      {sourceHidden && sourceToggle}
      <div className="segmented" role="group" aria-label="Viewer mode">
        <button
          disabled={Boolean(review) || historyPreview.active}
          className={rightMode === 'visual' && !review && !historyPreview.active ? 'active' : ''}
          aria-pressed={rightMode === 'visual' && !review && !historyPreview.active}
          onClick={() => switchRightMode('visual')}
        >
          Visual
        </button>
        <button
          className={rightMode === 'preview' || Boolean(review) || historyPreview.active ? 'active' : ''}
          aria-pressed={rightMode === 'preview' || Boolean(review) || historyPreview.active}
          onClick={() => switchRightMode('preview')}
        >
          Rendered
        </button>
      </div>
      {(rightMode === 'preview' || review || historyPreview.active) && (
        <button
          className={settings.viewerA4 ? 'viewer-option paper-toggle active' : 'viewer-option paper-toggle'}
          onClick={() => {
            scroll.set({ origin: 'command' });
            updateSettings({ ...settings, viewerA4: !settings.viewerA4 });
          }}
          title={settings.viewerA4 ? 'Return to continuous view' : 'Show A4 paper view'}
          aria-label="A4 paper view"
          aria-pressed={settings.viewerA4}
        >
          A4
        </button>
      )}
      <button
        className={settings.viewerJustified ? 'viewer-option active' : 'viewer-option'}
        onClick={() => updateSettings({ ...settings, viewerJustified: !settings.viewerJustified })}
        title="Justify viewer text"
        aria-label="Justify viewer text"
        aria-pressed={settings.viewerJustified}
      >
        <AlignJustify size={14} />
      </button>
      {(rightMode === 'preview' || review) && (
        <button
          className={pairedPointerEnabled ? 'viewer-option active' : 'viewer-option'}
          onClick={() => setPairedPointerEnabled((current) => !current)}
          title={pairedPointerEnabled ? 'Hide paired double pointer' : 'Show paired double pointer'}
          aria-label="Toggle paired double pointer"
          aria-pressed={pairedPointerEnabled}
        >
          <MousePointer2 size={14} />
        </button>
      )}
      {(rightMode === 'preview' || review) && trackChangesToggle}
      <span className="spacer" />
      {rightMode === 'preview' && canAskAgentAboutSelection && (
        <button
          className="pane-agent-action"
          onClick={() => askAgentAboutSelection(detached ? detachedViewerRoot?.ownerDocument.body : undefined)}
        >
          Ask AI agent
        </button>
      )}
      {settings.viewerA4 && (rightMode === 'preview' || review || historyPreview.active) ? (
        <div className="segmented paper-zoom" role="group" aria-label="A4 zoom">
          <button
            aria-label="Zoom out"
            disabled={settings.viewerA4Zoom <= 50}
            onClick={() => updateSettings({ ...settings, viewerA4Zoom: settings.viewerA4Zoom - 10 })}
          >
            −
          </button>
          <button
            aria-label="Reset A4 zoom"
            title="Reset A4 zoom to fit the page width"
            onClick={() => updateSettings({ ...settings, viewerA4Zoom: 100 })}
          >
            {settings.viewerA4Zoom}%
          </button>
          <button
            aria-label="Zoom in"
            disabled={settings.viewerA4Zoom >= 200}
            onClick={() => updateSettings({ ...settings, viewerA4Zoom: settings.viewerA4Zoom + 10 })}
          >
            +
          </button>
        </div>
      ) : (
        <span className="viewer-scale">
          {Math.round((settings.viewerFontSize / 17) * 100)}% view · {rendered?.engine ?? 'source model'}
        </span>
      )}
      <button
        className="viewer-option"
        onClick={detached ? reattachViewer : detachViewer}
        title={detached ? 'Return viewer to the main window' : 'Detach viewer to another window'}
        aria-label={detached ? 'Reattach viewer' : 'Detach viewer'}
      >
        {detached ? <Columns2 size={15} /> : <ExternalLink size={15} />}
      </button>
    </div>
  );

  const leaveExample = (reset: boolean) => {
    if (
      (reset || snapshot?.dirty || temporaryChanges) &&
      !window.confirm(
        `${reset ? 'Reset' : 'Exit'} the example? All changes in this tab will be lost. Download the project first to keep a copy.`,
      )
    )
      return;
    changeMode(reset);
  };
  const reviewExample = async () => {
    if (!git || !repo.branches.includes(suggestionBranch) || repo.currentBranch === suggestionBranch) {
      setNotice('Reset the example to restore the original review branches.');
      return;
    }
    if (snapshot?.dirty && !(await saveDocument())) return;
    if (activeSession.current === session) await reviewState.compare(suggestionBranch);
  };

  const inspectorToggle = (panel: Exclude<Inspector, undefined>, label: string, icon: ReactNode) => (
    <button
      onClick={() => toggleInspector(panel)}
      className={inspector === panel ? 'selected' : ''}
      title={label}
      aria-label={label}
      aria-pressed={inspector === panel}
    >
      {icon}
    </button>
  );

  return (
    <>
      <div
        className={`app ${inspector ? 'with-inspector' : ''} ${example ? 'with-example' : ''}`}
        style={{ '--files-width': `${settings.filesPaneWidth}px` } as CSSProperties}
      >
        <header className="topbar">
          <div className="brand" aria-label="Markroot">
            <BrandMark className="brand-mark" />
            <strong>Markroot</strong>
          </div>
          {example ? (
            <strong className="example-label">Example project</strong>
          ) : (
            <ProjectSwitcher
              projects={recentProjects}
              currentId={workspace ? workspaceIdRef.current : undefined}
              rootName={rootName}
              onSelect={(project) => void selectProject(project).catch(reportError)}
              onRemove={(id) => void removeProject(id).catch(reportError)}
              onRename={(id, name) => void renameProject(id, name).catch(reportError)}
              onOpen={() => void chooseFolder().catch(reportError)}
            />
          )}
          <div className="document-title">
            <FileCode2 size={16} />
            <span>{snapshot?.path ?? 'Open a Markdown or QMD file'}</span>
            {snapshot?.dirty && <CircleDot size={13} aria-label="Unsaved" />}
          </div>
          <div className="top-actions">
            {snapshot && (
              <button onClick={saveFromEditor} title="Save (Ctrl/Cmd+S)" aria-label="Save">
                <Save size={17} />
              </button>
            )}
            <button
              onClick={() => setFindOpen((open) => !open)}
              title="Find (Ctrl/Cmd+F)"
              aria-label="Find"
              aria-expanded={findOpen}
            >
              <Search size={17} />
            </button>
            {inspectorToggle(
              'comments',
              comments?.threads.length ? `Comments (${comments.threads.length})` : 'Comments',
              <>
                <MessageSquare size={17} />
                {comments?.threads.length ? <small>{comments.threads.length}</small> : null}
              </>,
            )}
            {inspectorToggle('history', 'History', <GitFork size={17} />)}
            {inspectorToggle('git', 'Git', <GitBranch size={17} />)}
            {inspectorToggle('export', 'Export', <Download size={17} />)}
            {inspectorToggle('statistics', 'Statistics', <BarChart3 size={17} />)}
            {inspectorToggle('settings', 'Settings', <Settings2 size={17} />)}
          </div>
        </header>

        {example && !review && (
          <ExampleBar
            workspace={workspace}
            snapshot={snapshot}
            busy={commentState.busy || exports.busy}
            onReview={() => void reviewExample().catch(reportError)}
            onReset={() => leaveExample(true)}
            onExit={() => leaveExample(false)}
            reportError={reportError}
          />
        )}
        {review && reviewState.reviewProgress && (
          <div className="reviewbar" role="region" aria-label="Branch review controls">
            <GitCompare size={15} />
            <strong>Branch review · {reviewState.reviewProgress.branch}</strong>
            <span className="reviewbar-status">
              {reviewState.reviewProgress.pending > 0
                ? `${reviewState.reviewProgress.pending} of ${review.changes.length} pending`
                : `All ${review.changes.length} changes decided`}
            </span>
            <div className="reviewbar-actions">
              <button
                className={
                  reviewState.reviewProgress.accepted === review.changes.length
                    ? 'reviewbar-action selected'
                    : 'reviewbar-action'
                }
                aria-pressed={reviewState.reviewProgress.accepted === review.changes.length}
                onClick={() => reviewState.decideAll('accept')}
              >
                Accept all
              </button>
              <button
                className={
                  reviewState.reviewProgress.rejected === review.changes.length
                    ? 'reviewbar-action selected reject'
                    : 'reviewbar-action'
                }
                aria-pressed={reviewState.reviewProgress.rejected === review.changes.length}
                onClick={() => reviewState.decideAll('reject')}
              >
                Reject all
              </button>
              <button
                className="reviewbar-action primary"
                disabled={reviewState.reviewProgress.pending > 0}
                onClick={() => {
                  void reviewState.apply().catch(reportError);
                }}
              >
                Apply reviewed result
              </button>
              <button
                className="reviewbar-close"
                onClick={() => {
                  resetReview();
                  if (inspector === 'review') setInspector(undefined);
                }}
                title="Cancel branch review"
                aria-label="Cancel review"
              >
                <X size={15} />
              </button>
            </div>
          </div>
        )}
        {findOpen && (
          <div className="findbar" role="search">
            <Search size={15} />
            <input
              ref={searchInput}
              aria-label="Find in source and rendered view"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setMatchCursor(-1);
              }}
              placeholder="Find in source and rendered view"
            />
            <button
              className={regularExpression ? 'find-option active' : 'find-option'}
              onClick={() => {
                setRegularExpression((value) => !value);
                setMatchCursor(-1);
              }}
              title="Use regular expression"
              aria-label="Use regular expression"
              aria-pressed={regularExpression}
            >
              .*
            </button>
            <button
              className="find-step"
              disabled={!matches.length}
              onClick={() => navigateMatch(-1)}
              title="Previous match"
              aria-label="Previous match"
            >
              ↑
            </button>
            <button
              className="find-step"
              disabled={!matches.length}
              onClick={() => navigateMatch(1)}
              title="Next match"
              aria-label="Next match"
            >
              ↓
            </button>
            <span aria-live="polite">{matches.length} source matches</span>
            <form
              className="goto-line"
              onSubmit={(event) => {
                event.preventDefault();
                const line = Number.parseInt(lineInput, 10);
                if (Number.isFinite(line) && line > 0) {
                  if (sourceHidden) updateSettings({ ...settings, sourceHidden: false });
                  setGoToLine(undefined);
                  window.setTimeout(() => setGoToLine(line), 0);
                }
              }}
            >
              <label htmlFor={lineInputId}>Line</label>
              <input
                id={lineInputId}
                inputMode="numeric"
                value={lineInput}
                onChange={(event) => setLineInput(event.target.value.replace(/\D/g, ''))}
                placeholder="#"
              />
              <button type="submit">Go</button>
            </form>
            <button
              onClick={() => {
                setSearch('');
                setFindOpen(false);
              }}
              title="Close find"
              aria-label="Close find"
            >
              <X size={15} />
            </button>
          </div>
        )}
        {notice && (!isReload || visible) && (
          <div
            key={isReload ? notice.version : undefined}
            className={isReload ? 'notice reload-notice' : 'notice'}
            style={isReload ? { animationDuration: `${RELOAD_NOTICE_MS}ms` } : undefined}
            role="status"
          >
            {isReload && <CircleAlert size={18} aria-hidden="true" />}
            <span>
              {isReload
                ? `Reloaded ${notice.reloaded} after an external change. Undo restores the previous text.`
                : notice}
            </span>
            {unavailableProject && (
              <button
                className="project-notice-remove"
                onClick={() => void removeProject(unavailableProject.id).catch(reportError)}
              >
                Remove from list
              </button>
            )}
            <button onClick={() => setNotice(undefined)} aria-label="Dismiss notice">
              <X size={14} />
            </button>
          </div>
        )}
        {externalChanges.conflict && (
          <div className="notice conflict-notice" role="alert">
            <CircleAlert size={18} />
            <span>
              {externalChanges.conflict.path} changed outside Markroot
              {snapshot?.dirty ? ' while you have unsaved edits' : ''}.
            </span>
            <button
              className="notice-action primary"
              onClick={externalChanges.loadDiskVersion}
              title="Replace the editor text with the version on disk. Your edits stay in Undo and History."
            >
              Load disk version
            </button>
            <button
              className="notice-action"
              onClick={externalChanges.keepMine}
              title="Keep the editor text. Saving replaces the version on disk."
            >
              Keep mine
            </button>
          </div>
        )}
        {aiErrorNotice && (
          <div className="notice error-notice" role="alert">
            <CircleAlert size={18} />
            <span>{aiErrorNotice}</span>
            <button onClick={() => setAiErrorNotice(undefined)} aria-label="Dismiss error">
              <X size={14} />
            </button>
          </div>
        )}

        <aside className="files-panel">
          <div className="panel-heading">
            <span>Workspace</span>
            <div className="panel-heading-actions">
              <button
                className={outlineOpen ? 'selected' : ''}
                disabled={!rendered?.outline?.length}
                onClick={() => setOutlineOpen((open) => !open)}
                title="Document outline"
                aria-label="Document outline"
                aria-expanded={outlineOpen}
              >
                <ListTree size={14} />
              </button>
              <button
                onClick={() => void refreshWorkspace().catch(reportError)}
                title="Refresh"
                aria-label="Refresh workspace"
              >
                <RefreshCw size={14} />
              </button>
            </div>
          </div>
          {outlineOpen && (
            <ScrollBound
              store={scroll}
              render={(position) => (
                <DocumentOutline
                  items={rendered?.outline ?? []}
                  activeBlock={position.target}
                  maxLevel={settings.outlineDepth}
                  showFigures={settings.outlineShowFigures}
                  showTables={settings.outlineShowTables}
                  onSelect={navigateOutline}
                  onMaxLevelChange={changeOutlineDepth}
                  onShowFiguresChange={changeOutlineFigures}
                  onShowTablesChange={changeOutlineTables}
                  onClose={closeOutline}
                />
              )}
            />
          )}
          {!workspace ? (
            example ? null : (
              <div className="empty-files">
                <div className="folder-illustration">
                  <Files size={28} />
                </div>
                <h2>Open a working folder</h2>
                <p>Markroot reads and writes the folder directly. Nothing is uploaded.</p>
                <button className="primary" onClick={() => void chooseFolder().catch(reportError)}>
                  Choose folder
                </button>
              </div>
            )
          ) : (
            <WorkspaceTree
              key={workspaceIdRef.current ?? rootName}
              entries={entries}
              activePath={snapshot?.path}
              gitStatus={gitStatus}
              onOpen={openWorkspaceFile}
              onCopy={copyPath}
            />
          )}
          <div className="side-footer">
            <button onClick={() => toggleInspector('citations')} aria-pressed={inspector === 'citations'}>
              <BookOpen size={15} />
              Citations
            </button>
            <span>Local only</span>
          </div>
          <PaneResizer
            className="files-resizer"
            label="Resize workspace tree"
            value={settings.filesPaneWidth}
            min={180}
            max={420}
            keyboardStep={12}
            onChange={resizeFilesPane}
          />
        </aside>

        <main
          className={`workspace ${detachedViewerRoot ? 'viewer-detached' : sourceHidden ? 'source-hidden' : ''}`}
          ref={workspacePane}
          style={{ '--source-width': `${settings.sourcePaneRatio * 100}%` } as CSSProperties}
        >
          {!presentedSnapshot && example ? (
            <div className="welcome" role="status">
              {notice ? 'Could not open the example. Try resetting it.' : 'Opening example…'}
            </div>
          ) : !presentedSnapshot ? (
            <div className="welcome">
              <BrandMark className="welcome-symbol" />
              <h1>Your local writing workspace</h1>
              <p>
                {workspace
                  ? 'Choose a Markdown or QMD file from the workspace.'
                  : 'Open a folder to work on your files, or try an editable paper without granting folder access.'}
              </p>
              <div className="welcome-actions">
                {!workspace && (
                  <button className="primary" onClick={() => void chooseFolder().catch(reportError)}>
                    Open folder
                  </button>
                )}
                <button className="try-example" onClick={() => changeMode(true)}>
                  <BookOpen size={16} /> Try an example
                </button>
              </div>
              {!workspace && (
                <RecentProjects
                  projects={recentProjects}
                  onSelect={(project) => void selectProject(project).catch(reportError)}
                  onRemove={(id) => void removeProject(id).catch(reportError)}
                  onRename={(id, name) => void renameProject(id, name).catch(reportError)}
                />
              )}
              <footer className="welcome-footer">
                <AgentGuideLink />
                <BuildInfo full />
              </footer>
            </div>
          ) : (
            <>
              <section className="pane source-pane" hidden={sourceHidden}>
                <div className="pane-title">
                  {!detachedViewerRoot && sourceToggle}
                  <span>{review ? 'Source · branch review' : 'Source'}</span>
                  {trackChangesToggle}
                  <span className="spacer" />
                  {canAskAgentAboutSelection && (
                    <button className="pane-agent-action" onClick={() => askAgentAboutSelection()}>
                      Ask AI agent
                    </button>
                  )}
                  {detachedViewerRoot && (
                    <>
                      <button
                        className="detached-indicator"
                        onClick={() => detachedViewerWindow.current?.focus()}
                        title="Focus the detached viewer"
                      >
                        <ExternalLink size={13} />
                        Viewer detached
                      </button>
                      <button
                        className="viewer-option"
                        onClick={reattachViewer}
                        title="Return viewer to this window"
                        aria-label="Reattach viewer"
                      >
                        <Columns2 size={15} />
                      </button>
                    </>
                  )}
                  <span>
                    {settings.sourceFontSize}px · Ln {currentLine}
                  </span>
                </div>
                <PaneErrorBoundary label="Source editor" resetKeys={[presentedSnapshot.path]}>
                  <ScrollBound
                    store={scroll}
                    render={(position) => {
                      const location = sourceScrollLocation(position, review, reviewPreviewSnapshot, presentedSnapshot);
                      return (
                        <SourceEditor
                          key={presentedSnapshot.path}
                          path={presentedSnapshot.path}
                          workspacePaths={workspacePaths}
                          value={presentedSnapshot.source}
                          comparisonBase={review ? undefined : comparisonBaseSource}
                          trackChangesOverride={reviewTrackChanges}
                          showTrackChanges={trackedChangesVisible}
                          activeTrackChange={activeSourceTrackChange}
                          readOnly={Boolean(review) || historyPreview.active}
                          blocks={presentedSnapshot.blocks}
                          search={search}
                          regularExpression={regularExpression}
                          dark={dark}
                          fontFamily={settings.sourceFont}
                          fontSize={settings.sourceFontSize}
                          activeBlock={location.target}
                          citationStatuses={resolvedCitations.statuses}
                          scrollTarget={position.origin === 'source' ? undefined : location.target}
                          scrollProgress={location.progress}
                          scrollAlignment={position.alignment}
                          cursorTarget={sourceCursorTarget}
                          goToLine={goToLine}
                          selectionTarget={agentSelection}
                          previewSelectionTarget={sourceSelectionTarget}
                          focusOnPreviewSelection={!sourceHidden && !commentsInteractive}
                          pointerStore={pointerStore}
                          pairedPointerEnabled={pairedPointerEnabled}
                          onChange={applySource}
                          onSelection={selectSource}
                          onSelectionComplete={completeSourceSelection}
                          onTrackChangeActivate={selectReviewChange}
                          onScroll={navigateFromSourceScroll}
                          onSave={saveFromEditor}
                          onFind={openFind}
                        />
                      );
                    }}
                  />
                </PaneErrorBoundary>
              </section>
              {!detachedViewerRoot && (
                <>
                  {!sourceHidden && (
                    <PaneResizer
                      label="Resize source and viewer panes"
                      value={settings.sourcePaneRatio}
                      min={0.25}
                      max={0.75}
                      keyboardStep={0.02}
                      pixelsPerUnit={workspacePaneWidth}
                      onChange={resizeSourcePane}
                    />
                  )}
                  <section className="pane right-pane">
                    {viewerToolbar(false)}
                    <div className="right-scroll" style={viewerWidthStyle}>
                      {renderViewerContent()}
                    </div>
                  </section>
                </>
              )}
            </>
          )}
        </main>

        {inspector && (
          <aside className="inspector" aria-label={panelTitle(inspector)}>
            <div className="inspector-head">
              <strong>{panelTitle(inspector)}</strong>
              <button onClick={closeInspector} title="Close panel" aria-label={`Close ${panelTitle(inspector)} panel`}>
                <PanelRight size={16} />
              </button>
            </div>
            <PaneErrorBoundary label={`${panelTitle(inspector)} panel`} resetKeys={[inspector]}>
              <Suspense fallback={null}>
                {inspector === 'history' && (
                  <HistoryPanel
                    tree={documentHistory.tree}
                    ready={documentHistory.ready && !review}
                    selectedId={historyPreview.selectedId}
                    compareId={historyPreview.compareId}
                    onSelect={(id) => {
                      resetReview();
                      historyPreview.select(id);
                    }}
                    onCompare={historyPreview.compare}
                    onCheckout={(id) => historyCommand('checkout', id)}
                    onStar={documentHistory.star}
                    onClose={historyPreview.close}
                    onUndo={() => historyCommand('undo')}
                    onRedo={() => historyCommand('redo')}
                  />
                )}
                {inspector === 'git' && (
                  <GitPanel
                    git={git}
                    error={repo.gitError}
                    status={gitStatus}
                    branches={repo.branches}
                    currentBranch={repo.currentBranch}
                    history={repo.history}
                    dirty={snapshot?.dirty ?? false}
                    message={repo.commitMessage}
                    setMessage={repo.setCommitMessage}
                    onStage={repo.stage}
                    onCommit={repo.createCommit}
                    onRefresh={repo.refreshPanel}
                    onCheckout={checkoutBranch}
                    onCreateBranch={repo.createBranch}
                    onRenameBranch={repo.renameBranch}
                    onDeleteBranch={repo.deleteBranch}
                    onMerge={mergeBranch}
                    onCompare={reviewState.compare}
                    onError={reportError}
                  />
                )}
                {inspector === 'review' && (
                  <ReviewPanel
                    draft={review}
                    activeChangeId={reviewState.activeChangeId}
                    attributionBusy={reviewState.attributionBusy}
                    onSelect={selectReviewChange}
                    onDecide={reviewState.decide}
                    onDecideAll={reviewState.decideAll}
                    onApply={() => {
                      void reviewState.apply().catch(reportError);
                    }}
                  />
                )}
                {inspector === 'comments' && (
                  <CommentsPanel
                    parsed={comments}
                    activeId={activeCommentId}
                    revealRequest={threadRevealRequest}
                    selection={selectedRange}
                    actorId={settings.profile.actorId}
                    edits={commentState.edits}
                    setEdit={commentState.setEdit}
                    onSaveEdit={commentState.saveEdit}
                    body={commentState.body}
                    setBody={setCommentBody}
                    focusRequest={commentFocusRequest}
                    replies={commentState.replies}
                    setReplies={commentState.setReplies}
                    onAdd={() => {
                      commentDraftRange.current = undefined;
                      void commentState.add().catch(reportError);
                    }}
                    onNavigate={navigateComment}
                    busy={commentState.busy || !commentsInteractive}
                    onRepair={commentState.repair}
                    onReply={commentState.reply}
                    onStatus={commentState.setStatus}
                    onDelete={commentState.remove}
                    onAskAgent={canAskAgent ? () => askAgentAboutSelection() : undefined}
                    onSendThreadToAgent={canAskAgent ? sendThreadToAgent : undefined}
                    voice={
                      settings.aiVoiceComments
                        ? {
                            state: voiceState,
                            shortcut: voiceShortcut,
                            onStart: startVoiceComment,
                            onStop: stopVoiceComment,
                            onCancel: cancelVoiceComment,
                          }
                        : undefined
                    }
                  />
                )}
                {inspector === 'citations' && (
                  <CitationsPanel records={citations} query={citationQuery} setQuery={setCitationQuery} />
                )}
                {inspector === 'export' && (
                  <ExportPanel
                    disabled={!snapshot}
                    busy={exports.busy}
                    progress={exports.progress}
                    onCancel={exports.cancel}
                    onExport={exports.exportDocument}
                  />
                )}
                {inspector === 'statistics' && (
                  <StatisticsPanel
                    document={statistics?.document}
                    selection={statistics?.selection}
                    includeCaptions={includeCaptions}
                    pending={Boolean(presentedSnapshot) && !statistics}
                    onIncludeCaptionsChange={setIncludeCaptions}
                    onNavigate={(section) => {
                      const item =
                        renderedSnapshot?.source === presentedSnapshot?.source
                          ? rendered?.outline?.find((entry) => entry.kind === 'section' && entry.from === section.from)
                          : undefined;
                      if (item) navigateOutline(item);
                      else navigateFromRight(section.blockId, section.from);
                    }}
                  />
                )}
                {inspector === 'settings' && (
                  <SettingsPanel
                    settings={settings}
                    aiModelSetup={aiModelSetup}
                    voiceModelSetup={voiceModelSetup}
                    agentFolder={workspace && !example ? { name: rootName, id: agentFolderId } : undefined}
                    allowedAgentFolders={agentConsent.folders}
                    onChange={updateSettings}
                    onAiCommitSuggestionsChange={updateAiCommitSuggestions}
                    onAiVoiceCommentsChange={updateAiVoiceComments}
                    onAgentConsentChange={agentConsent.setAllowed}
                    onAddAgentInstructions={() => void addAgentInstructions(agentGuideUrl()).catch(reportError)}
                    agentInbox={
                      agent.active && (
                        <AgentInboxList
                          items={agent.inbox}
                          onWithdraw={(id) => {
                            void agent.channel?.inbox.remove(id, 'withdraw').catch(reportError);
                          }}
                        />
                      )
                    }
                  />
                )}
              </Suspense>
            </PaneErrorBoundary>
          </aside>
        )}
        <footer className="status-bar">
          <span>
            {presentedSnapshot
              ? presentedSnapshot.dirty
                ? 'Unsaved changes'
                : example
                  ? 'Saved in this tab'
                  : 'Saved locally'
              : 'Local writing workspace'}
          </span>
          {presentedSnapshot && <AgentGuideLink />}
          <span className="spacer" />
          {agent.active && <span role="status">{agent.pickedUp ? 'AI agent picked up your request' : ''}</span>}
          {agent.active && allowedAgentFolder && (
            <button
              className="agent-channel-status"
              onClick={() => setInspector('settings')}
              title={`AI agents in ${rootName} can talk to this tab. Turn it off or manage pending requests in Settings.`}
            >
              Agent channel on
              {agent.inbox.length > 0 ? ` · ${agent.inbox.length} waiting` : ''}
            </button>
          )}
          {resolvedCitations.pendingCount > 0 && (
            <span className="citation-status-pending" role="status">
              {resolvedCitations.progress
                ? `Looking up citations (${resolvedCitations.progress.completed}/${resolvedCitations.progress.total})…`
                : `Looking up ${resolvedCitations.pendingCount} ${resolvedCitations.pendingCount === 1 ? 'citation' : 'citations'}…`}
            </span>
          )}
          {resolvedCitations.pendingCount === 0 && resolvedCitations.failedCount > 0 && (
            <button
              className="citation-status-error"
              onClick={resolvedCitations.retryFailed}
              title="Retry failed doi.org citation lookups"
            >
              {resolvedCitations.failedCount}{' '}
              {resolvedCitations.failedCount === 1 ? 'citation lookup' : 'citation lookups'} failed · Retry
            </button>
          )}
          {presentedSnapshot && (
            <button
              onClick={() => setInspector('statistics')}
              title="Open document statistics"
              aria-label="Open document statistics"
            >
              {statistics ? `${statistics.document.textOnly.words.toLocaleString()} words` : 'Counting…'}
            </button>
          )}
          {offline.phase === 'update-ready' && (
            <button
              className="update-ready"
              onClick={() => applyUpdate()}
              title="Reload to use the newer Markroot version"
            >
              Update ready · Reload
            </button>
          )}
          <BuildInfo />
        </footer>
      </div>
      {agentDraft?.portal && agentRequestDialog
        ? createPortal(agentRequestDialog, agentDraft.portal)
        : agentRequestDialog}
      {agentActivation.incoming && agentFolderId && !commitDialog && !agentRequestDialog && (
        <AgentActivationDialog
          folderName={rootName}
          request={agentActivation.incoming}
          onActivate={() => {
            agentConsent.setAllowed({ id: agentFolderId, name: rootName }, true);
            setNotice(`Agent channel activated for ${rootName}.`);
          }}
          onDismiss={agentActivation.dismiss}
        />
      )}
      {commitDialog && (
        <Suspense fallback={null}>
          <CommitProposalDialog
            phase={commitDialog.phase}
            progress={commitDialog.progress}
            proposal={commitDialog.proposal}
            fileCount={commitDialog.candidate?.paths.length ?? 0}
            ignored={commitDialog.candidate?.ignored}
            onProposalChange={changeProposal}
            onAccept={() => void acceptAiCommit().catch(reportError)}
            onRegenerate={() => void regenerateCommitProposal().catch(reportError)}
            onCancel={cancelAiCommit}
          />
        </Suspense>
      )}{' '}
      {detachedViewerRoot &&
        createPortal(
          <main className="detached-viewer">
            <div className="detached-viewer-title">
              <BrandMark className="detached-viewer-mark" />
              <strong>Markroot</strong>
              <span>{snapshot?.path ?? 'Viewer'}</span>
            </div>
            {viewerToolbar(true)}
            <div className="right-scroll" style={viewerWidthStyle}>
              {renderViewerContent()}
            </div>
          </main>,
          detachedViewerRoot,
        )}
    </>
  );
}

/** Re-renders only its pane when the shared scroll position changes, instead of the whole app. */
function ScrollBound({ store, render }: { store: ScrollStore; render(position: ScrollState): ReactNode }) {
  return <>{render(useScrollState(store))}</>;
}

function TrackChangesToggle({
  reviewing,
  open,
  visible,
  disabled,
  onToggle,
}: {
  reviewing: boolean;
  open: boolean;
  visible: boolean;
  disabled: boolean;
  onToggle(): void;
}) {
  const label = reviewing
    ? 'Branch changes are shown inline during review'
    : open
      ? 'Hide tracked changes in both panes'
      : 'Show tracked changes in both panes';
  return (
    <button
      className={visible ? 'viewer-option active' : 'viewer-option'}
      disabled={disabled}
      onClick={onToggle}
      title={label}
      aria-label={reviewing ? 'Branch changes shown in both panes' : label}
      aria-pressed={visible}
    >
      <GitCompare size={14} />
    </button>
  );
}

/** Maps the viewer's scroll position (in compared-branch offsets during review) onto the source pane's document. */
function sourceScrollLocation(
  position: ScrollState,
  review: ReviewDraft | undefined,
  reviewSnapshot: DocumentSnapshot | undefined,
  presented: DocumentSnapshot,
): { target: string | undefined; progress: number } {
  if (!review || !reviewSnapshot || !position.target) return { target: position.target, progress: position.progress };
  const compareBlock = reviewSnapshot.blocks.find((block) => block.id === position.target);
  if (!compareBlock) return { target: position.target, progress: position.progress };
  const compareOffset = compareBlock.from + Math.round((compareBlock.to - compareBlock.from) * position.progress);
  const currentOffset = mapReviewCompareOffset(review, compareOffset);
  const currentBlock = documentBlockAt(presented.blocks, currentOffset);
  return currentBlock
    ? { target: currentBlock.id, progress: blockProgress(currentOffset, currentBlock) }
    : { target: undefined, progress: 0 };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
// The default measure (47.059em ≈ 800px at 17px) scales with the viewer font size.
function viewerMaxWidth(percent: number): string {
  return percent === 0 ? 'none' : `${((47.059 * percent) / 100).toFixed(3)}em`;
}
function panelTitle(panel: Exclude<Inspector, undefined>): string {
  return {
    statistics: 'Statistics',
    history: 'History',
    git: 'Local Git',
    review: 'Track Changes',
    comments: 'Comments',
    citations: 'Citations',
    export: 'Export',
    settings: 'Settings',
  }[panel];
}
function usePageVisible(): boolean {
  const [visible, setVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
  );
  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return visible;
}

function lineAt(source: string, offset: number): number {
  return source.slice(0, offset).split('\n').length;
}

async function copyText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const input = document.createElement('textarea');
  input.value = value;
  input.style.position = 'fixed';
  input.style.opacity = '0';
  document.body.append(input);
  input.select();
  const copied = document.execCommand('copy');
  input.remove();
  if (!copied) throw new Error('Clipboard is unavailable.');
}
