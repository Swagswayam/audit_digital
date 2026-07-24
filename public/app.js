/**
 * Page Pulse frontend.
 *
 * Vanilla JS on purpose: one HTTP call, one render. Everything is inserted as
 * text nodes rather than innerHTML, so content fetched from a third-party page
 * can never execute in this origin.
 */
(function () {
  'use strict';

  var form = document.getElementById('audit-form');
  var input = document.getElementById('url-input');
  var button = document.getElementById('submit-button');
  var statusBox = document.getElementById('status');
  var reportBox = document.getElementById('report');

  var CIRCUMFERENCE = 2 * Math.PI * 52;
  var inFlight = null;

  /* Opened off disk? --------------------------------------------------
   * The audit needs the backend, so double-clicking index.html gets you a
   * page whose button silently does nothing. Say so plainly instead. */
  if (window.location.protocol === 'file:') {
    showSetupNotice();
    return;
  }

  /* Wiring ---------------------------------------------------------- */

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    run(input.value);
  });

  document.querySelectorAll('[data-example]').forEach(function (el) {
    el.addEventListener('click', function () {
      input.value = el.getAttribute('data-example');
      run(input.value);
    });
  });

  // Deep link support: /?url=example.com runs the audit on load.
  var preset = new URLSearchParams(window.location.search).get('url');
  if (preset) {
    input.value = preset;
    run(preset);
  }

  /* Request --------------------------------------------------------- */

  function run(rawUrl) {
    var url = (rawUrl || '').trim();
    if (!url) {
      showError('MISSING_URL', 'Enter a URL to audit.');
      input.focus();
      return;
    }

    // A second submit supersedes the first rather than racing it.
    if (inFlight) inFlight.abort();
    var controller = new AbortController();
    inFlight = controller;

    setBusy(true);
    showLoading(url);
    reportBox.hidden = true;

    fetch('/api/audit?url=' + encodeURIComponent(url), {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    })
      .then(function (response) {
        return response
          .json()
          .catch(function () {
            throw new Error('The server returned a response that was not JSON (HTTP ' + response.status + ').');
          })
          .then(function (payload) {
            return { response: response, payload: payload };
          });
      })
      .then(function (result) {
        if (!result.payload || result.payload.ok !== true) {
          var error = (result.payload && result.payload.error) || {};
          showError(
            error.code || 'HTTP_' + result.response.status,
            error.message || 'The audit failed.',
            error.details
          );
          return;
        }
        render(result.payload.data);
      })
      .catch(function (error) {
        if (error.name === 'AbortError') return;
        showError('NETWORK_ERROR', error.message || 'Could not reach the Page Pulse API.');
      })
      .finally(function () {
        if (inFlight === controller) {
          inFlight = null;
          setBusy(false);
        }
      });
  }

  function setBusy(busy) {
    button.disabled = busy;
    button.textContent = busy ? 'Auditing...' : 'Audit';
  }

  /* States ---------------------------------------------------------- */

  function showLoading(url) {
    statusBox.hidden = false;
    statusBox.className = 'status';
    clear(statusBox);

    var spinner = document.createElement('span');
    spinner.className = 'spinner';
    statusBox.appendChild(spinner);
    statusBox.appendChild(document.createTextNode('Fetching ' + url + '...'));
  }

  function showError(code, message, details) {
    statusBox.hidden = false;
    statusBox.className = 'status status--error';
    reportBox.hidden = true;
    clear(statusBox);

    var codeEl = document.createElement('span');
    codeEl.className = 'status__code';
    codeEl.textContent = code;
    statusBox.appendChild(codeEl);

    var messageEl = document.createElement('p');
    messageEl.style.margin = '0';
    messageEl.textContent = message;
    statusBox.appendChild(messageEl);

    var extra = describeDetails(details);
    if (extra) {
      var detailEl = document.createElement('p');
      detailEl.className = 'status__detail';
      detailEl.textContent = extra;
      statusBox.appendChild(detailEl);
    }
  }

  /**
   * Shown when the page is opened from the filesystem instead of being served
   * by the app. Without the backend there is nothing to call, so the form is
   * disabled and the two commands that fix it are put on screen.
   */
  function showSetupNotice() {
    input.disabled = true;
    button.disabled = true;
    input.placeholder = 'Start the server first';

    statusBox.hidden = false;
    statusBox.className = 'status status--error';
    clear(statusBox);

    var code = document.createElement('span');
    code.className = 'status__code';
    code.textContent = 'SERVER NOT RUNNING';
    statusBox.appendChild(code);

    var message = document.createElement('p');
    message.textContent =
      'This page was opened directly from disk, so the audit API is not available. Page Pulse is a server app - start it, then open the address it prints.';
    statusBox.appendChild(message);

    var commands = document.createElement('pre');
    commands.className = 'raw__body';
    commands.textContent = 'npm install\nnpm start\n\nthen open http://localhost:3000';
    statusBox.appendChild(commands);
  }

  function describeDetails(details) {
    if (!details || typeof details !== 'object') return '';
    var parts = [];
    Object.keys(details).forEach(function (key) {
      var value = details[key];
      if (value === null || value === undefined) return;
      if (typeof value === 'object') return;
      parts.push(key + ': ' + value);
    });
    return parts.join(' | ');
  }

  /* Render ---------------------------------------------------------- */

  function render(data) {
    statusBox.hidden = true;
    reportBox.hidden = false;

    renderScore(data.score);
    renderSummary(data);
    renderMetrics(data);
    renderChecks(data.checks || []);
    renderDetails(data);
    renderSamples(data.images);

    document.getElementById('raw-json').textContent = JSON.stringify(data, null, 2);
    reportBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function renderScore(score) {
    var value = typeof score === 'number' ? score : 0;
    document.getElementById('score-number').textContent = String(value);

    var arc = document.getElementById('score-arc');
    arc.style.strokeDashoffset = String(CIRCUMFERENCE * (1 - value / 100));
    arc.style.stroke =
      value >= 80
        ? 'var(--pass)'
        : value >= 55
          ? 'var(--warn)'
          : 'var(--fail)';
  }

  function renderSummary(data) {
    var link = document.getElementById('final-url');
    link.textContent = data.finalUrl;
    link.href = data.finalUrl;

    document.getElementById('page-title').textContent = data.page.title || 'No page title';

    var note = document.getElementById('redirect-note');
    if (data.redirected) {
      note.hidden = false;
      note.textContent =
        'Redirected ' +
        data.redirectChain.length +
        (data.redirectChain.length === 1 ? ' time' : ' times') +
        ' from ' +
        data.requestedUrl;
    } else {
      note.hidden = true;
    }
  }

  function renderMetrics(data) {
    var httpState = data.http.ok ? 'pass' : data.http.status < 400 ? 'warn' : 'fail';
    var timeState =
      data.timing.responseTimeMs < 800 ? 'pass' : data.timing.responseTimeMs < 2500 ? 'warn' : 'fail';
    var altState =
      data.images.missingAlt === 0 ? 'pass' : data.images.missingAlt > data.images.total / 2 ? 'fail' : 'warn';

    var tiles = [
      { label: 'HTTP status', value: data.http.status + (data.http.statusText ? ' ' + data.http.statusText : ''), state: httpState },
      { label: 'Response time', value: data.timing.responseTimeMs + ' ms', state: timeState },
      { label: 'H1 headings', value: data.headings.h1Count, state: data.headings.h1Count === 1 ? 'pass' : data.headings.h1Count === 0 ? 'fail' : 'warn' },
      { label: 'Images missing alt', value: data.images.missingAlt + ' / ' + data.images.total, state: altState },
      { label: 'Word count', value: '~' + data.content.wordCount, state: data.content.wordCount >= 300 ? 'pass' : data.content.wordCount >= 100 ? 'warn' : 'fail' },
      { label: 'Page size', value: formatBytes(data.http.contentLengthBytes), state: null },
    ];

    var list = document.getElementById('metrics');
    clear(list);

    tiles.forEach(function (tile) {
      var li = document.createElement('li');
      li.className = 'metric';

      var label = document.createElement('div');
      label.className = 'metric__label';
      label.textContent = tile.label;

      var value = document.createElement('div');
      value.className = 'metric__value' + (tile.state ? ' metric__value--' + tile.state : '');
      value.textContent = String(tile.value);

      li.appendChild(label);
      li.appendChild(value);
      list.appendChild(li);
    });
  }

  function renderChecks(checks) {
    var list = document.getElementById('checks');
    clear(list);

    var icons = { pass: 'OK', warn: '!', fail: 'X' };

    checks.forEach(function (check) {
      var li = document.createElement('li');
      li.className = 'check check--' + check.status;

      var icon = document.createElement('span');
      icon.className = 'check__icon';
      icon.textContent = icons[check.status] || '-';

      var body = document.createElement('div');
      var label = document.createElement('div');
      label.className = 'check__label';
      label.textContent = check.label;

      var message = document.createElement('p');
      message.className = 'check__message';
      message.textContent = check.message;

      body.appendChild(label);
      body.appendChild(message);
      li.appendChild(icon);
      li.appendChild(body);
      list.appendChild(li);
    });
  }

  function renderDetails(data) {
    var rows = [
      ['Title', data.page.title],
      ['Meta description', data.page.metaDescription],
      ['Canonical URL', data.page.canonical],
      ['Language', data.page.lang],
      ['Charset', data.page.charset],
      ['Viewport', data.page.viewport],
      ['Robots', data.page.robots],
      ['Content type', data.http.contentType],
      ['Server', data.http.server],
      ['Headings (h2 / h3)', data.headings.h2Count + ' / ' + data.headings.h3Count],
      ['Links (internal / external)', data.content.internalLinks + ' / ' + data.content.externalLinks],
      ['Fetched at', data.fetchedAt],
    ];

    var list = document.getElementById('details');
    clear(list);

    rows.forEach(function (row) {
      var dt = document.createElement('dt');
      dt.textContent = row[0];

      var dd = document.createElement('dd');
      if (row[1] === null || row[1] === undefined || row[1] === '') {
        dd.textContent = 'not set';
        dd.className = 'is-empty';
      } else {
        dd.textContent = String(row[1]);
      }

      list.appendChild(dt);
      list.appendChild(dd);
    });
  }

  function renderSamples(images) {
    var section = document.getElementById('samples');
    var list = document.getElementById('samples-list');
    clear(list);

    var samples = (images && images.missingAltSamples) || [];
    if (samples.length === 0) {
      section.hidden = true;
      return;
    }

    section.hidden = false;
    samples.forEach(function (sample) {
      var li = document.createElement('li');
      li.textContent = sample.src + '  (' + sample.reason + ')';
      list.appendChild(li);
    });
  }

  /* Utils ----------------------------------------------------------- */

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function formatBytes(bytes) {
    if (typeof bytes !== 'number') return '-';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }
})();
