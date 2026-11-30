/* Sprint Requirements Dashboard — security layer (load FIRST, in <head>).

   1. Neutralises HTML in free-text data coming from TFS and AHA, before the dashboard
      ever sees it. The characters  < > " '  are swapped for look-alike characters
      (‹ › ＂ ’) so a work-item title can never become markup or break out of an
      attribute / onclick string, wherever the dashboard inserts it. Rich-text
      descriptions are reduced to plain text. Picklist values (State, Status, Reason,
      Discipline …), paths, URLs and AHA workflow statuses are left untouched because
      the dashboard writes those back to TFS / AHA.
   2. PAT hand-off for report pages on the same site: written for 60 s only, then removed.
   3. Removes credentials left in long-lived storage by older versions. */
(function () {
  'use strict';

  // ---------- 1. free-text neutralising ----------
  const SAFE = { '<': '\u2039', '>': '\u203A', '"': '\uFF02', "'": '\u2019' };
  const neutral = s => s.replace(/[<>"']/g, c => SAFE[c]);
  const decodeEntities = s => s
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&amp;/gi, '&');
  const htmlToText = s => decodeEntities(String(s)
    .replace(/<\s*(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')).replace(/\n{3,}/g, '\n\n').trim();

  // TFS fields whose values are picklists / paths that get compared or written back
  const TFS_KEEP = new Set([
    'System.State', 'System.Reason', 'System.WorkItemType', 'System.TeamProject',
    'System.AreaPath', 'System.IterationPath', 'System.NodeName', 'System.AreaId', 'System.IterationId',
    'Casepoint.TFS.CustomFields.Status', 'Microsoft.VSTS.Common.Discipline',
    'Casepoint.TFS.CustomFields.TaskExecutionType', 'Microsoft.VSTS.Common.Priority',
    'Microsoft.VSTS.Common.Severity', 'Microsoft.VSTS.Common.ValueArea'
  ]);
  const TFS_RICH = /(^|\.)(Description|History|AcceptanceCriteria|ReproSteps|SystemInfo)$/;
  const ALWAYS_KEEP = new Set(['url', 'href', 'rel', 'id', 'rev', 'imageUrl', 'descriptor', 'path']);

  function cleanTfs(v, key, depth) {
    if (depth > 12 || v == null) return v;
    if (typeof v === 'string') {
      if (key && (ALWAYS_KEEP.has(key) || TFS_KEEP.has(key) || /Date$/.test(key))) return v;
      if (key && TFS_RICH.test(key)) return neutral(htmlToText(v));
      return neutral(v);
    }
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = cleanTfs(v[i], key, depth + 1); return v; }
    if (typeof v === 'object') { for (const k of Object.keys(v)) v[k] = cleanTfs(v[k], k, depth + 1); return v; }
    return v;
  }

  // AHA: comment / description bodies are rich HTML that the dashboard already sanitises
  // properly; workflow statuses are sent back to AHA, so they stay exact.
  function cleanAha(v, key, depth, inWorkflow) {
    if (depth > 14 || v == null) return v;
    if (typeof v === 'string') {
      if (inWorkflow || key === 'body' || ALWAYS_KEEP.has(key) || /_at$|url$/i.test(key || '')) return v;
      return neutral(v);
    }
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = cleanAha(v[i], key, depth + 1, inWorkflow); return v; }
    if (typeof v === 'object') {
      for (const k of Object.keys(v)) v[k] = cleanAha(v[k], k, depth + 1, inWorkflow || /workflow/i.test(k));
      return v;
    }
    return v;
  }

  function cleanerFor(url) {
    const u = String(url || '');
    if (/\/_apis\/wit\/(workitems|workitemsbatch)\b/i.test(u)) return d => cleanTfs(d, null, 0);
    if (/\.aha\.io\/api\//i.test(u)) return d => cleanAha(d, null, 0, false);
    return null;
  }

  if (typeof window.fetch === 'function') {
    const origFetch = window.fetch.bind(window);
    // Unaltered data — ONLY for copying values back to TFS (e.g. Create Requirement).
    // Anything read with it must be escaped before it is shown on the page.
    window._secRawFetch = origFetch;
    window.fetch = async function (input, init) {
      const res = await origFetch(input, init);
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const clean = cleanerFor(url);
        if (clean && res && typeof res.json === 'function') {
          const origJson = res.json.bind(res);
          Object.defineProperty(res, 'json', { configurable: true, value: async () => clean(await origJson()) });
        }
      } catch (e) { /* never block the request */ }
      return res;
    };
  }

  // ---------- 2. PAT hand-off for same-site report pages ----------
  const HANDOFF_MS = 60000;
  function purgeHandoff(force) {
    try {
      const exp = parseInt(localStorage.getItem('scr_pat_expires') || '0', 10);
      if (force || !exp || Date.now() >= exp) { localStorage.removeItem('scr_pat'); localStorage.removeItem('scr_pat_expires'); }
    } catch (e) {}
  }
  window._secHandoffPat = function (pat) {
    try {
      localStorage.setItem('scr_pat', pat);
      localStorage.setItem('scr_pat_expires', String(Date.now() + HANDOFF_MS));
      clearTimeout(window._secHandoffTimer);
      window._secHandoffTimer = setTimeout(() => purgeHandoff(true), HANDOFF_MS);
    } catch (e) {}
  };

  // ---------- 3. session-only credentials ----------
  window._secSession = {
    get: k => { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { sessionStorage.setItem(k, v); } catch (e) {} },
    del: k => { try { sessionStorage.removeItem(k); } catch (e) {} }
  };
  try {
    // PAT saved permanently by older versions → keep for this tab only, delete the permanent copy
    const old = localStorage.getItem('sprintTracker_pat');
    if (old) { if (!sessionStorage.getItem('sprintTracker_pat')) sessionStorage.setItem('sprintTracker_pat', old); localStorage.removeItem('sprintTracker_pat'); }
    // AHA key saved in a 30-day cookie by older versions → same treatment
    const m = document.cookie.match(/(?:^|; )aha_api_key=([^;]*)/);
    if (m) {
      if (!sessionStorage.getItem('aha_api_key')) sessionStorage.setItem('aha_api_key', decodeURIComponent(m[1]));
      document.cookie = 'aha_api_key=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/;SameSite=Lax';
    }
  } catch (e) {}
  purgeHandoff(false);
  window.addEventListener('pagehide', () => purgeHandoff(false));

  window._secTest = { cleanTfs, cleanAha, htmlToText, neutral };   // for testing only
})();
