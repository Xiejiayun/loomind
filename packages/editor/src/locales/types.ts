import type { CommandRejection, MindmapStructure, TopicShape } from "@loomind/core";

export interface EditorMessages {
  closeDialog: string;
  cancel: string;
  structures: Record<MindmapStructure, string>;
  shapes: Record<TopicShape, string>;
  toolbar: {
    exitZen: string;
    toggleAiTitle: string;
    toggleOutlineTitle: string;
    outlineSidebar: string;
    undo: string;
    redo: string;
    pitchTitle: string;
    pitch: string;
    zenTitle: string;
    import: string;
    export: string;
    formatTitle: string;
    format: string;
    more: string;
    viewSection: string;
  };
  dock: {
    toolbarAria: string;
    addChildTitle: string;
    subtopic: string;
    addSiblingTitle: string;
    sibling: string;
    insertElement: string;
    structureGroup: string;
    relationship: string;
    boundary: string;
    summary: string;
    callout: string;
    richMediaGroup: string;
    uploadImage: string;
    equation: string;
    note: string;
    hyperlink: string;
    defaultBoundary: string;
    defaultSummary: string;
    defaultCallout: string;
    defaultRelationship: string;
    defaultNote: string;
    linkDialogTitle: string;
    linkTabUrl: string;
    linkTabTopic: string;
    linkUrlPlaceholder: string;
    linkLabelPlaceholder: string;
    linkTopicSearch: string;
    linkSave: string;
    linkClear: string;
    noteDialogTitle: string;
    noteDialogPlaceholder: string;
    noteSave: string;
    noteClear: string;
    equationDialogTitle: string;
    equationDialogPlaceholder: string;
    equationSave: string;
    equationClear: string;
    connectGuide: (title: string) => string;
    connectCancel: string;
  };
  aiChat: {
    ariaLabel: string;
    title: string;
    topicActions: string;
    closeAria: string;
    emptyTitle: string;
    starterIdeas: string[];
    quickActions: {
      expand: { label: string; prompt: string };
      tasks: { label: string; prompt: string };
      summarize: { label: string; prompt: string };
      elaborateNote: { label: string; prompt: string };
      cluster: { label: string; prompt: string };
      restyle: { label: string; prompt: string };
      critique: { label: string; prompt: string };
    };
    reviewModeLabel: string;
    reviewModeTitle: string;
    redTeamBtn: string;
    proposalsHeading: (n: number) => string;
    multiContext: (title: string, count: number) => string;
    pending: string;
    searchHint: string;
    referencesHeading: (count: number) => string;
    sourceTypeLabels: {
      official: string;
      docs: string;
    };
    canvasUpdated: (summary: string) => string;
    errorFallback: string;
    errorPrefix: (msg: string) => string;
    locateNode: string;
    undoChange: string;
    resetContextAria: string;
    regenerate: string;
    regenerateConfirm: string;
    inputPlaceholderTopic: (title: string) => string;
    inputPlaceholderNew: string;
    inputPlaceholderFull: string;
    sendAria: string;
    stopAria: string;
    stoppedNotice: string;
    trialRemaining: (remaining: number) => string;
    trialEmptyHint: string;
    trialExhaustedTitle: string;
    trialExhaustedDesc: string;
    upgradeCta: string;
    readOnlyHint: string;
    emptyReadOnlyTitle: string;
    planHeading: string;
    stepsHeading: string;
    runningSummary: (done: number, total: number) => string;
    doneSummary: (steps: number, added: number, updated: number, durationMs?: number) => string;
    stoppedSummary: (steps: number) => string;
    errorSummary: (steps: number) => string;
    phaseLabels: {
      analyze: string;
      search: string;
      plan: string;
      execute: string;
      verify: string;
    };
    statsAdded: (n: number) => string;
    statsUpdated: (n: number) => string;
    statsLayout: (name: string) => string;
    intentAssumptionHint: string;
    clarifyHeading: string;
    clarifySubmit: string;
    clarifySkip: string;
    clarifyQuotaFree: string;
    outlineHeading: string;
    outlineConfirm: string;
    outlineBranchCount: (n: number) => string;
    outlineAddBranchPlaceholder: string;
    pivotHeading: string;
    pastedSourceHint: (count: number) => string;
    retryBtn: string;
    editPromptBtn: string;
    retryWithoutSearchBtn: string;
    continueBtn: string;
    undoPartialBtn: string;
    stoppedPartialCount: (n: number) => string;
    regenerateConfirmTitle: string;
    regenerateConfirmBtn: string;
    sheetExpand: string;
    sheetHalf: string;
    archetypes: Record<string, string>;
    granularities: Record<string, string>;
  };
  format: {
    closeAria: string;
    tabStyle: string;
    tabCanvas: string;
    tabMarkers: string;
    scopeTitle: (count: number) => string;
    scopeSelected: string;
    scopeLevel: string;
    scopeAll: string;
    copyStyle: string;
    pasteStyle: string;
    clearStyle: string;
    nodeShape: string;
    fillColor: string;
    textColor: string;
    fontSize: string;
    branchStructure: string;
    inheritStructure: string;
    canvasStructure: string;
    spacing: string;
    spacingCompact: string;
    spacingBalanced: string;
    spacingSpacious: string;
    skeleton: string;
    palette: string;
    styleSwitches: string;
    rainbowBranches: string;
    handdrawn: string;
    vectorMarkers: (count: number) => string;
    stickers: string;
    taskStatus: string;
    taskTodo: string;
    taskDone: string;
    taskRemove: string;
    equation: string;
    equationPlaceholder: string;
    labels: string;
    labelsPlaceholder: string;
    note: string;
    notePlaceholder: string;
  };
  importModal: {
    title: string;
    desc: string;
    chooseFile: string;
    reading: string;
    unsupported: string;
    fileTooLarge: (mb: number) => string;
    replaceConfirm: string;
    confirmImport: string;
    preservedLabel: string;
    importError: (msg: string) => string;
  };
  exportModal: {
    title: string;
    desc: string;
    backupLabel: string;
    backupDesc: string;
    exportHeading: string;
    exporting: string;
    downloadStarted: string;
    exportError: string;
    imageTooLarge: string;
    png1xLabel: string;
    png1xDesc: string;
    xmindLabel: string;
    xmindDesc: string;
    pdfLabel: string;
    pdfDesc: string;
    pdfExporting: string;
    pdfError: string;
    png2xLabel: string;
    png2xDesc: string;
    png3xLabel: string;
    png3xDesc: string;
    svgLabel: string;
    svgDesc: string;
    pptxLabel: string;
    pptxDesc: string;
    mdLabel: string;
    mdDesc: string;
    opmlLabel: string;
    opmlDesc: string;
    deliverablesHeading: string;
    prdBriefLabel: string;
    decisionMemoLabel: string;
    meetingMinutesLabel: string;
  };
  cmdk: {
    ariaLabel: string;
    placeholder: string;
    empty: string;
    groupAi: string;
    askAi: (query: string) => string;
    groupTopics: string;
    groupActions: string;
    findReplace: string;
    openAiPanel: string;
    switchOutline: string;
    enterPitch: string;
    fitView: string;
    zoomIn: string;
    zoomOut: string;
    resetZoom: string;
    groupStructure: string;
    switchStructure: (label: string) => string;
    groupPalette: string;
    switchPalette: (name: string) => string;
  };
  contextMenu: {
    askInChat: string;
    aiActionsHeading: string;
    addChild: string;
    addSibling: string;
    detachToFloating: string;
    copyTopic: string;
    cutTopic: string;
    pasteTopic: string;
    duplicateTopic: string;
    addCallout: string;
    addBoundary: string;
    addSummary: string;
    editNote: string;
    editHyperlink: string;
    connectRelationship: string;
    drillDown: string;
    deleteTopic: string;
    defaultCallout: string;
    defaultBoundary: string;
    defaultSummary: string;
  };
  shortcuts: {
    buttonTitle: string;
    heading: string;
    items: Array<[string, string]>;
  };
  sheetBar: {
    tabsAria: string;
    newSheetName: (idx: number) => string;
    removeSheetAria: (title: string) => string;
    addSheetTitle: string;
    zoomOut: string;
    resetZoom: string;
    zoomIn: string;
    fitView: string;
    minimap: string;
    outlineMode: string;
  };
  canvas: {
    startTouchHint: string;
    startHintPrefix: string;
    startHintMiddle: string;
    startHintSuffix: string;
    backToFullMap: string;
    drilledFallback: string;
    selectedCount: (n: number) => string;
    addBoundary: string;
    addSummary: string;
    recolor: string;
    defaultGroupBoundary: string;
    defaultGroupSummary: string;
  };
  topic: {
    editCalloutTitle: string;
    deleteCalloutTitle: string;
    toggleTaskTitle: string;
    editNoteTitle: string;
    quickAiTitle: string;
    quickMoreTitle: string;
    resizeWidthTitle: string;
    expandBranchTitle: string;
    collapseBranchTitle: string;
    bold: string;
    italic: string;
    strike: string;
    highlight: string;
    unsupportedImageMime: string;
    deleteImage: string;
    imageTooLarge: string;
  };
  findReplace: {
    ariaLabel: string;
    findPlaceholder: string;
    replacePlaceholder: string;
    toggleReplaceTitle: string;
    caseSensitiveTitle: string;
    prevMatch: string;
    nextMatch: string;
    closeTitle: string;
    replaceOne: string;
    replaceBtn: string;
    replaceAll: string;
    replaceAllBtn: string;
  };
  a11y: {
    canvasRoleDesc: string;
    canvasLabel: (title: string, count: number) => string;
    untitledTopic: string;
    level: (depth: number) => string;
    taskDone: string;
    taskTodo: string;
    taskProgress: (done: number, total: number) => string;
    collapsedChildren: (count: number) => string;
    childCount: (count: number) => string;
    hasNote: string;
    hasLink: string;
    multiSelected: (count: number) => string;
  };
  rejections: Record<CommandRejection["code"], string>;
  outliner: {
    title: string;
    fullTitle: string;
    totalTopics: (n: number) => string;
    defaultSubtopic: string;
    defaultNewTopic: string;
    addSubtopicTitle: string;
    searchPlaceholder: string;
    clearSearchAria: string;
    expandAll: string;
    collapseAll: string;
    tasksOnly: string;
    shortcutsHint: string;
    openFullscreen: string;
    backToMap: string;
    noMatches: string;
    toggleNoteTitle: string;
    notePlaceholder: string;
    closeSidebarAria: string;
  };
  pitch: {
    notesBtn: string;
    exportPptx: string;
    exitTitle: string;
    stepHint: string;
    speakerNotesTitle: string;
    noNotes: string;
    tocTitle: string;
    coverSections: (n: number) => string;
    coverWithSheet: (sheetTitle: string, n: number) => string;
    studioTitle: string;
    modeSetup: string;
    modeStudio: string;
    modePresent: string;
    backToStudio: string;
    backToMap: string;
    themeLabel: string;
    archetypeLabel: string;
    showBadges: string;
    hideBadges: string;
    addSlide: string;
    duplicateSlide: string;
    deleteSlide: string;
    dragSlide: string;
    toggleRail: string;
    slideThumbnailsAria: string;
    prevSlide: string;
    nextSlide: string;
    reorderOutlineSlide: string;
    removeOutlineSlide: string;
    resetSmart: string;
    staleUpdated: string;
    staleDeleted: string;
    jumpToTopic: string;
    qaTab: string;
    notesTab: string;
    openingHookLabel: string;
    talkingPointsLabel: string;
    overflowLabel: string;
    caveatsLabel: string;
    noQaItems: string;
    scenarioHeading: string;
    scenarios: Record<string, string>;
    audienceLabel: string;
    audiencePlaceholder: string;
    goalLabel: string;
    goalPlaceholder: string;
    densityLabel: string;
    densities: Record<string, string>;
    sparseHintTitle: string;
    sparseHintDesc: string;
    contextBoosterLabel: string;
    contextBoosterPlaceholder: string;
    smartCompileBtn: string;
    aiStoryboardBtn: string;
    aiGeneratingStoryboard: string;
    storyboardHeading: string;
    storyboardEmpty: string;
    generateDeckBtn: string;
    generatingDeck: (done: number, total: number) => string;
    stopGenerating: string;
    gapsHeading: string;
    gapFillPlaceholder: string;
    aiRefineBtn: string;
    aiRefining: string;
    slideOps: Record<string, string>;
    archetypeNames: Record<string, string>;
    signalSummary: (nodes: number, branches: number, density: string) => string;
    aiErrorFallback: string;
    newSlideTitle: string;
    newSlideSubtitle: string;
    brandAccentLabel: string;
    brandAccentReset: string;
    rhythmLabel: (score: number) => string;
    budgetWarning: (pct: number) => string;
    diffPreviewHeading: string;
    diffViewBefore: string;
    diffViewAfter: string;
    diffAccept: string;
    diffDiscard: string;
    staleBannerText: string;
    staleRefreshBtn: string;
    researchGapBtn: string;
    researchingGap: string;
    gapResultHeading: string;
    gapApplyToSlide: string;
    gapSyncToMindmap: string;
    gapDegradedNotice: string;
    syncMindmapBtn: string;
    syncMindmapTitle: string;
    syncMindmapEmpty: string;
    syncMindmapApply: string;
    syncMindmapApplied: (count: number) => string;
    closePanel: string;
    exportReadinessTitle: string;
    exportReadinessPlaceholderItem: (count: number, slides: number) => string;
    exportReadinessStaleItem: (updated: number, deleted: number) => string;
    exportReadinessNote: string;
    exportReadinessConfirm: string;
    exportReadinessCancel: string;
    badgeSource: string;
    badgeVerify: string;
    badgeSynthesis: string;
    taskDone: string;
    taskBlocked: string;
    taskInProgress: string;
    taskTodo: string;
    researchGapInline: string;
    customSlideEyebrow: string;
    newPointLead: string;
    newPointDetail: string;
    addCard: string;
    addBullet: string;
    addRow: string;
    addMilestone: string;
    depthLabel: string;
    autoStructure: string;
    focusSubtree: string;
    visualMediaPlaceholder: string;
    quadrantDefaultLabels: [string, string, string, string];
  };
  markerGroups: Record<string, string>;
  stickers: Record<string, string>;
  spatialDiff: {
    layerAria: string;
    barAria: string;
    pendingCount: (n: number) => string;
    accept: string;
    reject: string;
    acceptOne: string;
    rejectOne: string;
    acceptAll: string;
    rejectAll: string;
    locateFirst: string;
    acceptedBadge: string;
    rejectedBadge: string;
  };
  evidence: {
    drawerAria: string;
    eyebrow: string;
    openBadgeTitle: string;
    markVerified: string;
    noCitations: string;
    origins: {
      source: string;
      ai: string;
      human: string;
    };
  };
  fidelity: {
    heading: string;
    lossless: string;
    degraded: string;
    omitted: string;
    full: string;
  };
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Array<infer _U>
    ? T[K]
    : T[K] extends (...args: never[]) => unknown
      ? T[K]
      : T[K] extends Record<string, unknown>
        ? DeepPartial<T[K]>
        : T[K];
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function mergeEditorMessages(
  base: EditorMessages,
  patch: DeepPartial<EditorMessages>,
): EditorMessages {
  const result: Record<string, unknown> = { ...base };
  for (const key of Object.keys(patch) as Array<keyof EditorMessages>) {
    const patchVal = patch[key];
    if (patchVal === undefined) continue;
    const baseVal = base[key];
    if (isPlainObject(baseVal) && isPlainObject(patchVal)) {
      result[key] = mergePlain(baseVal, patchVal);
    } else {
      result[key] = patchVal;
    }
  }
  return result as unknown as EditorMessages;
}

function mergePlain(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    const prev = out[k];
    if (isPlainObject(prev) && isPlainObject(v)) {
      out[k] = mergePlain(prev, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}
