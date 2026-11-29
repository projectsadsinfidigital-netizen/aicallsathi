/**
 * The universal website widget (served at /api/v1/widget/v1.js). Plain ES2017,
 * no dependencies, rendered in Shadow DOM so it never clashes with the host
 * page's CSS. All text is set with textContent (never innerHTML).
 *
 *   <script src="https://API/api/v1/widget/v1.js" data-site="vxs_…" async></script>
 *   <div data-voxlead-form="FORM_ID"></div>
 *
 * Analytics are anonymous (random visitor id in localStorage, no cookies) and are
 * skipped entirely when the browser sends Do Not Track or Global Privacy Control.
 * Requests use Content-Type text/plain so no CORS preflight is needed.
 */
export const WIDGET_SCRIPT = String.raw`(function () {
  'use strict';
  if (window.__voxleadWidget) return;
  window.__voxleadWidget = true;
  var script = document.currentScript || document.querySelector('script[data-site][src*="/widget/v1.js"]');
  if (!script) return;
  var site = script.getAttribute('data-site') || '';
  var base = new URL(script.src).origin + '/api/v1/widget/sites/' + encodeURIComponent(site);
  var noop = function () {};
  var dnt = navigator.doNotTrack === '1' || window.doNotTrack === '1' || navigator.globalPrivacyControl === true;

  function rid(n) {
    var a = new Uint8Array(n || 12);
    crypto.getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  function stored(store, key, make) {
    try { var v = store.getItem(key); if (!v) { v = make(); store.setItem(key, v); } return v; } catch (e) { return make(); }
  }
  var visitor = dnt ? undefined : stored(localStorage, 'vx_vid', function () { return rid(12); });

  // UTM parameters of the landing page, kept for the browser session.
  var q = new URLSearchParams(location.search);
  var utm = JSON.parse(stored(sessionStorage, 'vx_utm', function () {
    return JSON.stringify({ utmSource: q.get('utm_source') || undefined, utmMedium: q.get('utm_medium') || undefined, utmCampaign: q.get('utm_campaign') || undefined });
  }) || '{}');
  var landingReferrer = stored(sessionStorage, 'vx_ref', function () { return document.referrer || ''; });

  function post(path, body) {
    return fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body), keepalive: true }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw (j && j.error) || { message: 'Request failed' }; return j.data; });
    });
  }
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    for (var k in attrs || {}) {
      if (k === 'text') el.textContent = attrs[k];
      else if (k === 'on') for (var ev in attrs.on) el.addEventListener(ev, attrs.on[ev]);
      else if (attrs[k] !== undefined && attrs[k] !== false) el.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    }
    (kids || []).forEach(function (c) { if (c) el.appendChild(c); });
    return el;
  }
  function assign(a, b) { for (var k in b) if (b[k] !== undefined) a[k] = b[k]; return a; }

  var cfg = null;
  function track(type, extra) {
    if (!cfg || !cfg.analytics || !visitor) return;
    var e = assign({ type: type, path: location.pathname, referrer: document.referrer || undefined }, utm);
    post('/events', { visitorId: visitor, events: [assign(e, extra || {})] }).catch(noop);
  }

  var CSS = ':host{all:initial;font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111827}' +
    '*{box-sizing:border-box;font:inherit}' +
    '.vx-form{display:grid;gap:10px;max-width:480px}' +
    'label{display:grid;gap:4px;font-weight:500}' +
    'input,textarea,select{width:100%;padding:8px 10px;border:1px solid #d1d5db;border-radius:8px;background:#fff;color:#111827}' +
    'textarea{min-height:80px;resize:vertical}' +
    '.vx-check{display:flex;gap:8px;align-items:flex-start;font-weight:400}' +
    '.vx-check input{width:auto;margin-top:3px}' +
    'button{cursor:pointer;border:0;border-radius:8px;padding:9px 14px;color:#fff;background:var(--vx,#2563eb);font-weight:600}' +
    'button[disabled]{opacity:.6;cursor:default}' +
    '.vx-err{color:#b91c1c;font-size:12px;font-weight:400}' +
    '.vx-ok{padding:12px;border-radius:8px;background:#ecfdf5;color:#065f46}' +
    '.vx-hp{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}' +
    '.vx-fab{position:fixed;right:20px;bottom:20px;z-index:2147483000;border-radius:999px;padding:12px 18px;box-shadow:0 6px 20px rgba(0,0,0,.2)}' +
    '.vx-panel{position:fixed;right:20px;bottom:76px;z-index:2147483000;width:min(360px,calc(100vw - 40px));height:min(520px,calc(100vh - 110px));display:flex;flex-direction:column;background:#fff;border:1px solid #e5e7eb;border-radius:14px;box-shadow:0 12px 36px rgba(0,0,0,.2);overflow:hidden}' +
    '.vx-head{display:flex;justify-content:space-between;align-items:center;padding:12px 14px;color:#fff;background:var(--vx,#2563eb);font-weight:600}' +
    '.vx-head button{background:transparent;padding:2px 6px;font-size:18px}' +
    '.vx-log{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px;background:#f9fafb}' +
    '.vx-msg{max-width:85%;padding:8px 11px;border-radius:12px;white-space:pre-wrap;word-wrap:break-word}' +
    '.vx-bot{align-self:flex-start;background:#fff;border:1px solid #e5e7eb}' +
    '.vx-me{align-self:flex-end;color:#fff;background:var(--vx,#2563eb)}' +
    '.vx-bar{display:flex;gap:6px;padding:10px;border-top:1px solid #e5e7eb}' +
    '.vx-link{background:transparent;color:var(--vx,#2563eb);padding:4px 0;font-weight:500;text-align:left}' +
    '.vx-note{font-size:11px;color:#6b7280;padding:0 12px 8px}';

  function shadowHost(el) {
    var root = el.attachShadow ? el.attachShadow({ mode: 'open' }) : el;
    root.appendChild(h('style', { text: CSS }));
    return root;
  }

  // ---------------------------------------------------------------- forms
  function renderForm(el, form) {
    el.setAttribute('data-voxlead-rendered', '1');
    var root = shadowHost(el);
    var opened = Date.now();
    var submissionId = rid(16);
    var inputs = {};
    var errors = {};
    var rows = form.fields.map(function (f) {
      var id = 'vx-' + f.key;
      var input;
      if (f.type === 'textarea') input = h('textarea', { id: id, name: f.key, required: f.required, maxlength: '5000' });
      else if (f.type === 'select') input = h('select', { id: id, name: f.key, required: f.required }, [h('option', { value: '', text: 'Choose…' })].concat(f.options.map(function (o) { return h('option', { value: o, text: o }); })));
      else if (f.type === 'checkbox') input = h('input', { id: id, name: f.key, type: 'checkbox', required: f.required });
      else input = h('input', { id: id, name: f.key, type: f.type === 'phone' ? 'tel' : f.type, required: f.required, maxlength: '300', autocomplete: f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : f.maps === 'fullName' ? 'name' : undefined });
      inputs[f.key] = input;
      errors[f.key] = h('span', { class: 'vx-err', role: 'alert' });
      var label = f.label + (f.required ? ' *' : '');
      if (f.type === 'checkbox') return h('label', { class: 'vx-check', for: id }, [input, h('span', { text: label }), errors[f.key]]);
      return h('label', { for: id }, [h('span', { text: label }), input, errors[f.key]]);
    });
    var honeypot = h('input', { name: 'website', tabindex: '-1', autocomplete: 'off' });
    var consentBox = form.consent && form.consent.enabled ? h('input', { type: 'checkbox', name: 'vx_consent' }) : null;
    var formErr = h('div', { class: 'vx-err', role: 'alert' });
    var button = h('button', { type: 'submit', text: form.submitLabel });
    var el2 = h('form', { class: 'vx-form', novalidate: true, 'aria-label': form.name }, rows.concat([
      h('div', { class: 'vx-hp', 'aria-hidden': 'true' }, [h('label', { text: 'Leave this empty' }, [honeypot])]),
      consentBox ? h('label', { class: 'vx-check' }, [consentBox, h('span', { text: form.consent.text })]) : null,
      formErr,
      button,
    ]));
    el2.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var values = {};
      for (var k in inputs) { values[k] = inputs[k].type === 'checkbox' ? inputs[k].checked : inputs[k].value; errors[k].textContent = ''; }
      formErr.textContent = '';
      button.disabled = true;
      post('/forms/' + form.id + '/submissions', assign({
        submissionId: submissionId, visitorId: visitor, values: values, consent: !!(consentBox && consentBox.checked),
        pageUrl: location.href.split('#')[0], referrer: landingReferrer || undefined, elapsedMs: Date.now() - opened, website: honeypot.value || undefined,
      }, utm)).then(function (r) {
        root.replaceChild(h('div', { class: 'vx-ok', role: 'status', text: (r && r.message) || form.successMessage }), el2);
      }).catch(function (e) {
        button.disabled = false;
        var list = e && Array.isArray(e.details) ? e.details : [];
        list.forEach(function (d) { if (errors[d.path]) errors[d.path].textContent = d.message; });
        if (!list.length) formErr.textContent = (e && e.message) || 'Something went wrong. Please try again.';
      });
    });
    root.appendChild(el2);
    track('form_view', { formId: form.id });
  }

  function renderForms() {
    var nodes = document.querySelectorAll('[data-voxlead-form]:not([data-voxlead-rendered])');
    Array.prototype.forEach.call(nodes, function (el) {
      var id = el.getAttribute('data-voxlead-form');
      var form = cfg.forms.filter(function (f) { return f.id === id; })[0];
      if (form) renderForm(el, form);
    });
  }

  // ---------------------------------------------------------------- chatbot
  function renderChat(bot) {
    var host = h('div', { 'data-voxlead-chat': '1' });
    host.style.setProperty('--vx', bot.color);
    document.body.appendChild(host);
    var root = shadowHost(host);
    var session = null;
    var log = h('div', { class: 'vx-log', role: 'log', 'aria-live': 'polite' });
    var input = h('input', { 'aria-label': 'Message', maxlength: '1000', placeholder: 'Type your message…' });
    var send = h('button', { type: 'submit', text: 'Send' });
    var bar = h('form', { class: 'vx-bar' }, [input, send]);
    var leave = h('button', { type: 'button', class: 'vx-link', text: 'Leave your contact details' });
    var panel = h('div', { class: 'vx-panel', role: 'dialog', 'aria-label': bot.title, hidden: true }, [
      h('div', { class: 'vx-head' }, [h('span', { text: bot.title }), h('button', { type: 'button', 'aria-label': 'Close chat', text: '×', on: { click: toggle } })]),
      log,
      h('div', { style: 'padding:0 12px;background:#f9fafb' }, [leave]),
      bar,
      h('div', { class: 'vx-note', text: 'You are chatting with an automated assistant.' }),
    ]);
    var fab = h('button', { type: 'button', class: 'vx-fab', 'aria-expanded': 'false', text: bot.title, on: { click: toggle } });
    root.appendChild(panel);
    root.appendChild(fab);

    function say(text, mine) { log.appendChild(h('div', { class: 'vx-msg ' + (mine ? 'vx-me' : 'vx-bot'), text: text })); log.scrollTop = log.scrollHeight; }
    function busy(b) { send.disabled = b; input.disabled = b || !session || session.ended; }
    function toggle() {
      var open = panel.hasAttribute('hidden');
      if (open) panel.removeAttribute('hidden'); else panel.setAttribute('hidden', '');
      fab.setAttribute('aria-expanded', String(open));
      if (open && !session) {
        busy(true);
        post('/chat', { visitorId: visitor, pageUrl: location.href.split('#')[0] }).then(function (r) {
          session = { id: r.sessionId, token: r.token, ended: r.ended };
          r.messages.forEach(function (m) { say(m.text); });
          busy(false);
          input.focus();
        }).catch(function () { say('The chat is unavailable right now. Please try again later.'); });
      }
    }
    bar.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var text = input.value.trim();
      if (!text || !session || session.ended) return;
      input.value = '';
      say(text, true);
      busy(true);
      post('/chat/' + session.id + '/messages', { token: session.token, text: text }).then(function (r) {
        r.messages.forEach(function (m) { say(m.text); });
        session.ended = r.ended;
        busy(false);
        if (r.ended) leave.click();
      }).catch(function (e) { say((e && e.message) || 'Message not sent.'); busy(false); });
    });
    leave.addEventListener('click', function () {
      if (!session || session.leadSent || log.querySelector('form')) return;
      var name = h('input', { 'aria-label': 'Name', placeholder: 'Name', maxlength: '120', autocomplete: 'name' });
      var email = h('input', { 'aria-label': 'Email', type: 'email', placeholder: 'Email', maxlength: '320', autocomplete: 'email' });
      var phone = h('input', { 'aria-label': 'Phone', type: 'tel', placeholder: 'Phone', maxlength: '40', autocomplete: 'tel' });
      var hp = h('input', { name: 'website', tabindex: '-1', autocomplete: 'off' });
      var consent = bot.consent && bot.consent.enabled ? h('input', { type: 'checkbox' }) : null;
      var err = h('div', { class: 'vx-err', role: 'alert' });
      var go = h('button', { type: 'submit', text: 'Send details' });
      var f = h('form', { class: 'vx-form vx-msg vx-bot', novalidate: true }, [name, email, phone, h('div', { class: 'vx-hp', 'aria-hidden': 'true' }, [hp]),
        consent ? h('label', { class: 'vx-check' }, [consent, h('span', { text: bot.consent.text })]) : null, err, go]);
      f.addEventListener('submit', function (ev) {
        ev.preventDefault();
        go.disabled = true;
        err.textContent = '';
        post('/chat/' + session.id + '/lead', { token: session.token, name: name.value, email: email.value.trim() || undefined, phone: phone.value.trim() || undefined, consent: !!(consent && consent.checked), website: hp.value || undefined })
          .then(function () { session.leadSent = true; log.removeChild(f); say('Thank you! Our team will get back to you.'); })
          .catch(function (e) { go.disabled = false; err.textContent = (e && e.details && e.details[0] && e.details[0].message) || (e && e.message) || 'Please check your details.'; });
      });
      log.appendChild(f);
      log.scrollTop = log.scrollHeight;
      name.focus();
    });
    busy(true);
  }

  // ---------------------------------------------------------------- start
  function start() {
    fetch(base + '/config').then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (!j || !j.data) return;
      cfg = j.data;
      track('page_view');
      var push = history.pushState;
      history.pushState = function () { push.apply(this, arguments); setTimeout(function () { track('page_view'); }, 0); };
      window.addEventListener('popstate', function () { track('page_view'); });
      renderForms();
      if (window.MutationObserver) new MutationObserver(renderForms).observe(document.body, { childList: true, subtree: true });
      if (cfg.chatbot && cfg.chatbot.enabled) renderChat(cfg.chatbot);
    }).catch(noop);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
`;
