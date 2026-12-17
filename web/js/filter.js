/**
 * Graph Filter
 *
 * Handles filtering of nodes and edges based on user criteria.
 * See docs/ux/search-filter.md for specification.
 */

// The initial window and the reset window are the same on both clients.
const DEFAULT_DATE_WINDOW_DAYS = 30;

class GraphFilter {
  constructor(cy) {
    this.cy = cy;
    this.setSourceFilters();
    // Derive initial viewPreset from the active view so the velocity
    // filter is only applied when actually on the trending view.
    const initialView = (typeof AppState !== 'undefined' && AppState.currentView) || 'trending';
    this.setViewPreset(initialView === 'trending' ? 'trending' : 'all');
  }

  // A source owns its selections. The view and date range are derived after loading.
  setSourceFilters({ types = defaultEntityTypes(), kinds = ['asserted', 'inferred'], minConfidence = 0.3 } = {}) {
    this.filters = {
      dateStart: null,
      dateEnd: null,
      types: new Set(types),
      // 'hypothesis' edges are intentionally OFF by default. They are
      // speculative claims not backed by direct evidence; showing them
      // by default would clutter the base graph with low-signal noise.
      // Users can enable them via the Relationship Kind filter panel.
      kinds: new Set(kinds),
      minConfidence,
      viewPreset: 'all'
    };
  }

  /**
   * Set date range filter
   */
  setDateRange(start, end) {
    this.filters.dateStart = start;
    this.filters.dateEnd = end;
  }

  /**
   * Toggle an entity type
   */
  toggleType(type, enabled) {
    if (enabled) {
      this.filters.types.add(type);
    } else {
      this.filters.types.delete(type);
    }
  }

  /**
   * Set all types at once
   */
  setTypes(types) {
    this.filters.types = new Set(types);
  }

  /**
   * Toggle a relationship kind
   */
  toggleKind(kind, enabled) {
    if (enabled) {
      this.filters.kinds.add(kind);
    } else {
      this.filters.kinds.delete(kind);
    }
  }

  /**
   * Set minimum confidence threshold
   */
  setMinConfidence(value) {
    this.filters.minConfidence = value;
  }

  /**
   * Set view preset (all, trending, new)
   */
  setViewPreset(preset) {
    this.filters.viewPreset = preset;
  }

  /**
   * Apply all filters to the graph
   */
  apply() {
    const { cy, filters } = this;

    // Start with all elements visible
    cy.elements().removeClass('filtered-out');

    // Filter nodes
    cy.nodes().forEach(node => {
      let visible = true;

      // Type filter
      if (!filters.types.has(node.data('type'))) {
        visible = false;
      }

      // Date filter (by lastSeen)
      if (visible && filters.dateStart) {
        const lastSeen = node.data('lastSeen');
        if (lastSeen && lastSeen < filters.dateStart) {
          visible = false;
        }
      }

      if (visible && filters.dateEnd) {
        const firstSeen = node.data('firstSeen');
        if (firstSeen && firstSeen > filters.dateEnd) {
          visible = false;
        }
      }

      // View preset filters
      if (visible && filters.viewPreset === 'trending') {
        const velocity = node.data('velocity') || 0;
        // Bridge nodes (non-trending entities that reconnect isolated trending
        // entities) are exempt from the velocity threshold — they exist only
        // to provide graph connectivity, not as trending signals.
        const isBridge = node.data('bridge') === true;
        if (velocity < 0.1 && !isBridge) {
          visible = false;
        }
      }

      if (visible && filters.viewPreset === 'new') {
        const firstSeen = node.data('firstSeen');
        if (!isNewNode(firstSeen)) {
          visible = false;
        }
      }

      if (!visible) {
        node.addClass('filtered-out');
      }
    });

    // Filter edges
    cy.edges().forEach(edge => {
      let visible = true;

      // Kind filter
      if (!filters.kinds.has(edge.data('kind'))) {
        visible = false;
      }

      // Confidence filter
      const confidence = edge.data('confidence') || 0;
      if (confidence < filters.minConfidence) {
        visible = false;
      }

      // Hide edges connected to hidden nodes
      if (edge.source().hasClass('filtered-out') ||
          edge.target().hasClass('filtered-out')) {
        visible = false;
      }

      if (!visible) {
        edge.addClass('filtered-out');
      }
    });

    // Update visibility
    cy.elements('.filtered-out').hide();
    cy.elements().not('.filtered-out').show();

    // Update label visibility for remaining nodes
    if (typeof updateLabelVisibility === 'function') {
      updateLabelVisibility(cy);
    }

    // Contextual empty state: distinguish "filtered out" from "no data"
    const totalNodes = cy.nodes().length;
    const visibleNodes = cy.nodes().not('.filtered-out').length;
    if (totalNodes > 0 && visibleNodes === 0) {
      showFilterEmptyState();
    } else {
      hideFilterEmptyState();
    }

    // Emit event for UI updates
    this.cy.emit('filtersApplied', { count: this.getActiveFilterCount() });
  }

  /**
   * Reset all filters to defaults
   */
  reset() {
    this.setSourceFilters();
    this.apply();
  }

  /**
   * Get count of active (non-default) filters
   */
  getActiveFilterCount() {
    let count = 0;
    if (this.filters.dateStart || this.filters.dateEnd) count++;
    const allTypeCount = defaultEntityTypes().length;
    if (this.filters.types.size < allTypeCount) count++;
    if (this.filters.kinds.size < 3) count++;
    if (this.filters.minConfidence > 0) count++;
    if (this.filters.viewPreset !== 'all') count++;
    return count;
  }

  /**
   * Get current filter state (for UI sync)
   */
  getState() {
    return { ...this.filters };
  }
}

/**
 * Default entity type groups (AI domain fallback).
 * Overridden by domain config typeGroups if available.
 */
const _DEFAULT_TYPE_GROUPS = [
  { label: 'People & Organizations', types: ['Org', 'Person', 'Program'] },
  { label: 'Technology',             types: ['Model', 'Tool', 'Tech', 'Dataset', 'Benchmark'] },
  { label: 'Knowledge',              types: ['Paper', 'Repo', 'Topic'] },
  { label: 'Context',                types: ['Document', 'Event', 'Location', 'Other'] },
];

/**
 * Get type groups from domain config or fall back to defaults.
 * If domain config provides typeGroups, use those. Otherwise, if it provides
 * entityTypes without groups, auto-generate a single "All Types" group.
 */
function getTypeGroups() {
  const dc = filterDomainConfig();
  if (dc && dc.typeGroups && dc.typeGroups.length > 0) return dc.typeGroups;
  if (dc && dc.entityTypes && dc.entityTypes.length > 0) {
    return [{ label: 'All Types', types: dc.entityTypes }];
  }
  return _DEFAULT_TYPE_GROUPS;
}

// Both bundled samples use the default AI taxonomy, regardless of the live domain.
function filterDomainConfig() {
  if (typeof AppState === 'undefined') return null;
  return AppState.dataSource === 'live' ? AppState.domainConfig : null;
}

function defaultEntityTypes() {
  const types = filterDomainConfig()?.entityTypes;
  return types?.length ? types : _DEFAULT_TYPE_GROUPS.flatMap(group => group.types);
}

/**
 * Get CSS variable name for an entity type's dot color.
 * Convention: --color-{lowercase type name}
 */
function getTypeDotVar(type) {
  return `--color-${type.toLowerCase()}`;
}

/**
 * Populate type filter checkboxes dynamically, grouped by category with color dots.
 * Re-generates the HTML and re-attaches change listeners so counts
 * stay in sync whenever the underlying graph data changes.
 *
 * @param {Object} cy - Cytoscape instance
 * @param {GraphFilter} [filter] - optional filter instance for re-binding
 */
function populateTypeFilters(cy, filter) {
  const typeFiltersContainer = document.getElementById('type-filters');
  if (!typeFiltersContainer) return;

  // Get types that actually exist in the current graph
  const existingTypes = new Set();
  cy.nodes().forEach(node => {
    existingTypes.add(node.data('type'));
  });

  // Generate grouped checkboxes with color dots
  typeFiltersContainer.innerHTML = getTypeGroups().map(group => {
    const checkboxes = group.types.map(type => {
      const disabled = !existingTypes.has(type);
      const count = disabled ? 0 : cy.nodes(`[type="${type}"]`).length;
      const dotVar = getTypeDotVar(type);
      return `
        <label class="checkbox-label${disabled ? ' checkbox-label--inactive' : ''}">
          <input type="checkbox" data-type="${type}" ${disabled ? 'disabled' : 'checked'} />
          <span class="entity-type-dot" style="background:var(${dotVar})"></span>
          ${type}${count > 0 ? ` (${count})` : ''}
        </label>`;
    }).join('');

    return `<div class="type-group">
      <div class="type-group-label">${group.label}</div>
      ${checkboxes}
    </div>`;
  }).join('');

  // Re-attach change listeners after regenerating the HTML
  if (filter) {
    typeFiltersContainer.querySelectorAll('[data-type]').forEach(cb => {
      cb.addEventListener('change', () => {
        filter.toggleType(cb.dataset.type, cb.checked);
      });
    });
  }
}

/**
 * Initialize filter panel UI
 */
function initializeFilterPanel(filter) {
  // Populate type filters dynamically (pass filter for event binding)
  populateTypeFilters(filter.cy, filter);

  // --- Date presets (calculate from anchor) ---
  const datePresets = document.querySelectorAll('.date-presets button');
  datePresets.forEach(btn => {
    btn.addEventListener('click', () => {
      const days = btn.dataset.days;
      AppState.activePresetDays = (days === 'all') ? null : parseInt(days);
      applyDateFilterFromAnchor();
    });
  });

  // Entity type checkbox change listeners are now attached inside
  // populateTypeFilters() so they survive HTML regeneration.

  // Select all/none types (existing small buttons below the list)
  document.getElementById('select-all-types')?.addEventListener('click', () => {
    const checkboxes = document.querySelectorAll('[data-type]:not([disabled])');
    checkboxes.forEach(cb => {
      cb.checked = true;
      filter.toggleType(cb.dataset.type, true);
    });
  });

  document.getElementById('select-no-types')?.addEventListener('click', () => {
    const checkboxes = document.querySelectorAll('[data-type]:not([disabled])');
    checkboxes.forEach(cb => {
      cb.checked = false;
      filter.toggleType(cb.dataset.type, false);
    });
  });

  // Resolve groups on each click because the source can change.
  function applyQuickFilter(enabledTypes) {
    const checkboxes = document.querySelectorAll('[data-type]:not([disabled])');
    checkboxes.forEach(cb => {
      const on = enabledTypes === null || enabledTypes.includes(cb.dataset.type);
      cb.checked = on;
      filter.toggleType(cb.dataset.type, on);
    });
  }

  document.getElementById('quick-filter-all')?.addEventListener('click', () => {
    applyQuickFilter(null);   // null = enable all
  });
  document.getElementById('quick-filter-tech')?.addEventListener('click', () => {
    const group = getTypeGroups().find(g => /tech|craft/i.test(g.label));
    applyQuickFilter(group?.types || ['Model', 'Tool', 'Tech', 'Dataset', 'Benchmark']);
  });
  document.getElementById('quick-filter-orgs')?.addEventListener('click', () => {
    const group = getTypeGroups().find(g => /people|actor|org|compan/i.test(g.label));
    applyQuickFilter(group?.types || ['Org', 'Person', 'Program']);
  });
  document.getElementById('quick-filter-none')?.addEventListener('click', () => {
    applyQuickFilter([]);     // empty = disable all
  });

  // Kind checkboxes
  const kindCheckboxes = document.querySelectorAll('[data-kind]');
  kindCheckboxes.forEach(checkbox => {
    checkbox.addEventListener('change', () => {
      filter.toggleKind(checkbox.dataset.kind, checkbox.checked);
    });
  });

  // Confidence slider
  const confidenceSlider = document.getElementById('filter-confidence');
  const confidenceValue = document.getElementById('confidence-value');
  if (confidenceSlider && confidenceValue) {
    confidenceSlider.addEventListener('input', () => {
      const value = parseInt(confidenceSlider.value) / 100;
      confidenceValue.textContent = `${confidenceSlider.value}%`;
      filter.setMinConfidence(value);
    });
  }

  // Apply button
  document.getElementById('apply-filters')?.addEventListener('click', () => {
    filter.apply();
  });

  // Reset button
  document.getElementById('reset-filters')?.addEventListener('click', () => {
    filter.reset();

    // Restore view-appropriate preset so trending velocity filter
    // only applies on the trending view, not on claims/mentions/etc.
    const currentView = AppState.currentView || 'trending';
    filter.setViewPreset(currentView === 'trending' ? 'trending' : 'all');

    // Keep the default window inside the loaded snapshot.
    AppState.anchorDate = AppState.isSnapshot ? AppState.dateRange.end : today();
    AppState.activePresetDays = DEFAULT_DATE_WINDOW_DAYS;
    const dateInput = document.getElementById('date-anchor');
    if (dateInput) dateInput.value = AppState.anchorDate;
    applyDateFilterFromAnchor();

    // Repopulate type filters after reset (pass filter for event re-binding)
    populateTypeFilters(filter.cy, filter);
    syncFilterUI(filter);
  });

  // NOTE: Filter panel toggle is handled in app.js to avoid duplicate handlers
}

// Keep the mobile menu and filter sheet in sync with the desktop preset behavior.
function syncDatePresets() {
  const active = String(AppState.activePresetDays ?? 'all');
  document.querySelectorAll('.date-presets button').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.days === active);
  });
}

function applyDateFilterFromAnchor() {
  const { filter, activePresetDays: days } = AppState;
  if (!filter) return;
  if (days === null) {
    filter.setDateRange(null, null);
  } else {
    const end = AppState.anchorDate || today();
    const start = new Date(new Date(end).getTime() - days * 86400000);
    filter.setDateRange(start.toISOString().slice(0, 10), end);
  }
  filter.apply();
  syncDatePresets();
  updateDateRangeDisplay(filter.getState(), days);
}

// Desktop shows the actual filtered dates next to the picker. Date-only ISO
// strings parse as UTC, so format local midnight to keep the same calendar day.
function updateDateRangeDisplay({ dateStart, dateEnd }, days) {
  const info = document.getElementById('date-range-info');
  if (!info) return;

  const label = day => formatDate(day + 'T00:00:00');
  const range = days === null ? 'All dates' : `${label(dateStart)} – ${label(dateEnd)}`;
  info.textContent = AppState.isSnapshot ? `${range} (snapshot)` : range;
  if (AppState.isSnapshot) {
    const latest = AppState.dateRange.end;
    info.title = AppState.dataSource === 'live'
      ? `Snapshot: latest article ${latest}. This domain is not currently being updated.`
      : `Sample data through ${latest}`;
  } else {
    info.title = days === null ? 'Showing all dates' : `Showing ${days} days ending ${dateEnd}`;
  }
}

/** Sync filter UI with filter state. */
function syncFilterUI(filter) {
  const state = filter.getState();

  // Sync type checkboxes
  document.querySelectorAll('[data-type]').forEach(cb => {
    cb.checked = state.types.has(cb.dataset.type);
  });

  // Sync kind checkboxes
  document.querySelectorAll('[data-kind]').forEach(cb => {
    cb.checked = state.kinds.has(cb.dataset.kind);
  });

  // Sync confidence slider
  const slider = document.getElementById('filter-confidence');
  const value = document.getElementById('confidence-value');
  if (slider && value) {
    slider.value = Math.round(state.minConfidence * 100);
    value.textContent = `${slider.value}%`;
  }
}

/**
 * Initialize filters (wrapper function called by app.js)
 * @param {Object} cy - Cytoscape instance
 * @returns {GraphFilter} The filter instance
 */
function initializeFilters(cy) {
  const filter = new GraphFilter(cy);
  initializeFilterPanel(filter);
  return filter;
}

/**
 * Show the empty-state overlay with a filter-specific message and reset button.
 * Called when all nodes are filtered out (data exists but nothing passes the filter).
 */
function showFilterEmptyState() {
  const emptyState = document.getElementById('empty-state');
  const heading = document.getElementById('empty-state-heading');
  const msg = document.getElementById('empty-state-message');
  const hint = document.getElementById('empty-state-hint');
  const resetBtn = document.getElementById('empty-state-reset');
  if (!emptyState) return;
  if (heading) heading.textContent = 'Nothing to show';
  if (msg) msg.textContent = 'Your filters are hiding all nodes. Try widening your date range or enabling more entity types.';
  if (hint) hint.classList.add('hidden');
  if (resetBtn) resetBtn.classList.remove('hidden');
  emptyState.classList.remove('hidden');
}

/**
 * Hide the filter-caused empty state (called when filters allow ≥1 visible node).
 */
function hideFilterEmptyState() {
  const emptyState = document.getElementById('empty-state');
  const hint = document.getElementById('empty-state-hint');
  const resetBtn = document.getElementById('empty-state-reset');
  // Only hide if it was showing a filter-caused state, not a no-data state
  const heading = document.getElementById('empty-state-heading');
  if (heading && heading.textContent === 'Nothing to show') {
    if (emptyState) emptyState.classList.add('hidden');
    if (hint) hint.classList.remove('hidden');
    if (resetBtn) resetBtn.classList.add('hidden');
  }
}

/**
 * Reset filters and hide the empty-state overlay.
 * Called by the "Reset Filters" button inside the empty-state overlay.
 */
function resetFiltersFromEmptyState() {
  if (!AppState.filter) return;
  AppState.filter.reset();
  const currentView = AppState.currentView || 'trending';
  AppState.filter.setViewPreset(currentView === 'trending' ? 'trending' : 'all');
  AppState.filter.apply();
  if (typeof populateTypeFilters === 'function') {
    populateTypeFilters(AppState.filter.cy, AppState.filter);
  }
  if (typeof syncFilterUI === 'function') {
    syncFilterUI(AppState.filter);
  }
  if (typeof applyDateFilterFromAnchor === 'function') {
    applyDateFilterFromAnchor();
  }
}
