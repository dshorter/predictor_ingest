/** Shared data source controls for the desktop and mobile graph. */
function getDataUrl(view, source = AppState.dataSource, tier = AppState.currentTier) {
  const root = AppState.dataRoot;
  if (source === 'tour-sample') return `${root}/sample/${view}.json`;
  const path = source === 'sample' ? tier : `live/${AppState.domain}`;
  return `${root}/graphs/${path}/${view}.json`;
}

// Keep the sample switch usable even when no live export has been published.
async function loadInitialGraph({ fallbackToSample = false } = {}) {
  const { currentView, dataSource } = AppState;
  try {
    return await loadGraphData(getDataUrl(currentView));
  } catch (error) {
    if (dataSource !== 'live') throw error;
    console.warn('Live graph unavailable:', error);
    if (fallbackToSample) {
      const data = await loadGraphData(getDataUrl(currentView, 'sample'));
      AppState.dataSource = 'sample';
      return data;
    }
    const meta = { view: currentView, nodeCount: 0, edgeCount: 0 };
    handleGraphMeta(meta);
    document.getElementById('empty-state-message').textContent = 'Live data could not be loaded.';
    return { meta, elements: { nodes: [], edges: [] } };
  }
}

function initializeDataSource() {
  // Each client has already chosen the appropriate long or short domain name.
  AppState.liveTitle = document.title;
  AppState.sourceSettings = new Map();
  const toggle = document.getElementById('sample-toggle');
  toggle.disabled = false;
  toggle.addEventListener('click', () => {
    switchView(AppState.currentView, AppState.dataSource === 'live' ? 'sample' : 'live');
  });
  document.querySelectorAll('input[name="data-source"]').forEach(radio => {
    radio.addEventListener('change', () => switchView(AppState.currentView, radio.value));
  });
  document.querySelectorAll('input[name="sample-tier"]').forEach(radio => {
    radio.addEventListener('change', () => switchView(AppState.currentView, 'sample', radio.value));
  });
  syncDataSource();
}

// Keep the switch, title and filter radios tied to the graph that actually loaded.
function syncDataSource() {
  const { dataSource, currentTier, liveTitle } = AppState;
  const sample = dataSource !== 'live';
  const tour = dataSource === 'tour-sample';
  const size = currentTier[0].toUpperCase() + currentTier.slice(1);
  const title = document.querySelector('.app-title');
  const sampleTitle = tour ? 'Tour sample' : `${size} sample`;
  title.textContent = sample ? sampleTitle : liveTitle;
  document.title = title.textContent;
  document.getElementById('cy').setAttribute('aria-label', `${title.textContent} visualization`);

  const toggle = document.getElementById('sample-toggle');
  toggle.setAttribute('aria-checked', String(sample));
  toggle.title = sample ? `Return to live data for ${liveTitle}` : `Explore the ${size.toLowerCase()} sample`;
  document.querySelectorAll('input[name="data-source"]').forEach(radio => {
    radio.checked = radio.value === (sample ? 'sample' : 'live');
  });
  document.getElementById('sample-tier-list').classList.toggle('hidden', !sample);
  document.querySelectorAll('input[name="sample-tier"]').forEach(radio => {
    radio.checked = !tour && radio.value === currentTier;
  });
}

// Source-specific filters and selections must not leak into the other graph.
function changeDataSource(source, tier, previousAnchor) {
  const { cy, filter, dataSource, sourceSettings } = AppState;
  if (dataSource === 'tour-sample') {
    const url = new URL(location.href);
    url.searchParams.delete('sample');
    url.searchParams.delete('tour');
    history.replaceState(history.state, '', url);
  }

  clearSearch(cy);
  if (typeof isFocusActive === 'function' && isFocusActive()) exitFocus(cy);
  if (typeof closeAllPanels === 'function') closeAllPanels();
  if (typeof dismissBottomSheet === 'function') dismissBottomSheet();
  AppState.dataSource = source;
  AppState.currentTier = tier;
  if (source !== dataSource) {
    sourceSettings.set(dataSource, {
      anchorDate: previousAnchor,
      activePresetDays: AppState.activePresetDays,
      filters: filter.getState()
    });
    const saved = sourceSettings.get(source);
    // "All" is a deliberately null preset, distinct from a first visit.
    AppState.activePresetDays = saved ? saved.activePresetDays : DEFAULT_DATE_WINDOW_DAYS;
    AppState.anchorDate = saved?.anchorDate || (AppState.isSnapshot ? AppState.dateRange.end : today());
    document.getElementById('date-anchor').value = AppState.anchorDate;
    filter.setSourceFilters(saved?.filters);
  }
  syncDataSource();
}

async function switchView(view, source = AppState.dataSource, tier = AppState.currentTier) {
  if (AppState.isLoading) return;
  // loadGraphData pins the date input to the snapshot on success.
  const { cy, filter, dataSource, currentTier, anchorDate } = AppState;
  const changingData = source !== dataSource || tier !== currentTier;
  const toggle = document.getElementById('sample-toggle');
  const canvas = document.getElementById('cy');
  const viewSelect = document.getElementById('view-selector');
  const controls = document.querySelectorAll(
    'input[name="data-source"], input[name="sample-tier"], #view-selector, .menu-option[data-view]'
  );
  AppState.isLoading = true;
  toggle.setAttribute('aria-disabled', 'true');
  controls.forEach(control => { control.disabled = true; });
  if (viewSelect && !prefersReducedMotion) canvas.classList.add('view-switching');
  showLoading();

  try {
    const data = await loadGraphData(getDataUrl(view, source, tier));
    if (changingData) changeDataSource(source, tier, anchorDate);
    cy.elements().remove();
    addElements(cy, data.elements);
    AppState.currentView = view;
    // Allow the desktop toolbar to reflow when its heading changes.
    if (changingData && viewSelect) setTimeout(() => cy.resize(), 50);
    layoutGraphView(cy);
    filter.setViewPreset(view === 'trending' ? 'trending' : 'all');
    populateTypeFilters(cy, filter);
    syncFilterUI(filter);
    applyDateFilterFromAnchor();
    if (typeof applyLens === 'function' && source === 'live') applyLens(cy);
    updateStatsDisplay(cy);
    if (typeof refreshHotPanel === 'function') refreshHotPanel(cy);
    const label = source === 'live' ? 'Live data' : document.title;
    announceToScreenReader(`${label}. ${view} view. ${cy.nodes().length} nodes.`);
  } catch (error) {
    console.error('Failed to switch graph:', error);
    canvas.classList.remove('view-switching');
    syncDataSource();
    if (viewSelect) viewSelect.value = AppState.currentView;
    document.querySelectorAll('.menu-option[data-view]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.view === AppState.currentView);
    });
    const message = `Could not load the ${view} view for ${source === 'live' ? 'live' : 'sample'} data.`;
    showWarning(message);
    announceToScreenReader(message);
  } finally {
    hideLoading();
    controls.forEach(control => { control.disabled = false; });
    toggle.removeAttribute('aria-disabled');
    AppState.isLoading = false;
  }
}
