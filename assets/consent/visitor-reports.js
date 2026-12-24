/*
 * Cookie choices and visitor reports for status.chubbyclub.com (CLUB-8944).
 *
 * Status is an Upptime static site, so it cannot use the shared
 * TrackingConsentBanner. This file follows the same standard by hand (a5box
 * docs/standards/LOGGING_TRACKING_AND_DATA.md §2.2 and §2.5):
 *
 * - The banner text is the approved copy, word for word
 *   (chubby-packages shell TRACKING_BANNER_COPY, disclosure version
 *   tracking-banner-2026-11-27). Only Measurement is offered: it is the one
 *   optional bucket this site uses.
 * - The visit counter loads only after the visitor allows Measurement, and
 *   only on status.chubbyclub.com. It is the pinned v1 with Subresource
 *   Integrity, from the collector's public address: this file is public, so it
 *   never names a staff tool's address (CLUB-12031).
 * - Each saved choice sends one anonymous consent receipt to the hub.
 *
 * The choice stays on this site: it is stored in this origin's localStorage
 * and never shared with other chubbyclub.com sites.
 */
;(function () {
  'use strict'

  if (typeof window === 'undefined' || typeof document === 'undefined') return
  // Svelte may insert this script a second time when the page hydrates.
  if (window.__ccStatusConsent) return
  window.__ccStatusConsent = true

  var HOST = 'status.chubbyclub.com'
  var TRACKER = {
    id: 'cc-visit-counter',
    src: 'https://collect.chubbyclub.com/track/v1.js',
    integrity: 'sha384-g54UqhteTZ0WJh2DpawNGP8bdsSP7oIxON003TPjkhdMZLVAW4kk7SzJULxfTp4T',
    siteId: 'e103fc0f-2ef5-4451-b000-680e67785b97',
  }
  var CONSENT_KEY = 'cb-dashboard-analytics-consent-v1'
  var SAVED_AT_KEY = 'cc-status-consent-saved-at'
  var CONSENT_ID_KEY = 'cc-status-consent-id'
  var ASK_AGAIN_MS = 365 * 24 * 60 * 60 * 1000
  var RECEIPT_ENDPOINT = 'https://api.chubbyclub.com/api/v1/consent/receipts'
  var DISCLOSURE_VERSION = 'tracking-banner-2026-11-27'
  // Added from here, not as a `links` entry in .upptimerc.yml: Sapper's export
  // crawls <link href>, and a crawled path becomes a folder the assets copy
  // cannot overwrite.
  var STYLESHEET = '/consent/visitor-reports.css'
  // The shared footer's label for the link that reopens the banner (shell ClubFooter).
  var FOOTER_LINK = 'Cookie preferences'

  // The approved copy (standard §2.2). Do not edit here: a copy change is made
  // in the shared package first, with a new disclosure version.
  var COPY = {
    title: 'Cookie choices',
    body: "We use cookies to keep the site working and, with your OK, to learn what's working and make it better.",
    allowAll: 'Allow all',
    onlyNecessary: 'Only necessary',
    choices: 'Choose by type',
    saved: 'Saved. You can change it anytime from the cookie link at the bottom of the page.',
    gpcNotice: "Your browser's privacy signal is on. Opt-out request honored.",
    save: 'Save choices',
    alwaysOn: 'Always on',
    necessary: { label: 'Necessary', description: 'Keeps the site working and remembers this choice.' },
    measurement: { label: 'Measurement', description: 'Counts visits and clicks so we can see what is working.' },
  }

  function store() {
    try {
      return window.localStorage
    } catch (error) {
      return null
    }
  }

  function read(key) {
    var storage = store()
    if (!storage) return null
    try {
      return storage.getItem(key)
    } catch (error) {
      return null
    }
  }

  function write(key, value) {
    var storage = store()
    if (!storage) return false
    try {
      storage.setItem(key, value)
      return storage.getItem(key) === value
    } catch (error) {
      return false
    }
  }

  function gpcOn() {
    try {
      return window.navigator.globalPrivacyControl === true
    } catch (error) {
      return false
    }
  }

  /** The stored choice: 'accepted', 'declined', or null when none is current. */
  function storedChoice() {
    var value = read(CONSENT_KEY)
    if (value !== 'accepted' && value !== 'declined') return null
    var savedAt = Number(read(SAVED_AT_KEY))
    if (!isFinite(savedAt) || savedAt <= 0 || Date.now() - savedAt > ASK_AGAIN_MS) return null
    return value
  }

  function trackerScript() {
    var script = document.getElementById(TRACKER.id)
    // A foreign element with our id is never touched or granted.
    if (!script || script.tagName !== 'SCRIPT' || script.getAttribute('data-site-id') !== TRACKER.siteId) return null
    return script
  }

  /** The pinned counter listens for this exact event name, so it cannot be renamed here. */
  function announce(granted) {
    try {
      window.dispatchEvent(
        new CustomEvent('control-station:consent', { detail: { consentKey: CONSENT_KEY, granted: granted } })
      )
    } catch (error) {
      // No CustomEvent: the attribute alone still guards every send.
    }
  }

  /** Loads the tracker, or re-grants the one already on the page. */
  function grant() {
    if (window.location.hostname !== HOST) return
    var existing = trackerScript()
    if (existing) {
      existing.setAttribute('data-consent-granted', 'true')
      announce(true)
      return
    }
    if (document.getElementById(TRACKER.id)) return
    var script = document.createElement('script')
    script.id = TRACKER.id
    script.src = TRACKER.src
    script.integrity = TRACKER.integrity
    script.crossOrigin = 'anonymous'
    script.setAttribute('data-site-id', TRACKER.siteId)
    script.setAttribute('data-consent-key', CONSENT_KEY)
    script.setAttribute('data-consent-granted', 'true')
    document.head.appendChild(script)
  }

  /** Stops the tracker at once, before the stored value changes. */
  function withdraw() {
    var existing = trackerScript()
    if (existing) existing.setAttribute('data-consent-granted', 'false')
    announce(false)
  }

  /** Saves and applies a choice. Returns whether it was stored; a refusal applies to this page either way. */
  function save(allowMeasurement) {
    if (!allowMeasurement) {
      withdraw()
      var stored = write(CONSENT_KEY, 'declined')
      if (!stored) {
        // Best effort: never leave a readable acceptance behind.
        var storage = store()
        try {
          if (storage) storage.removeItem(CONSENT_KEY)
        } catch (error) {
          // Nothing more to do: the attribute already denies this page.
        }
      }
      return write(SAVED_AT_KEY, String(Date.now())) && stored
    }
    if (!write(CONSENT_KEY, 'accepted')) {
      // The tracker requires readable acceptance; without it nothing may send.
      withdraw()
      return false
    }
    write(SAVED_AT_KEY, String(Date.now()))
    grant()
    return true
  }

  // ---- Consent receipt (standard §2.5) ----

  function uuid() {
    var cryptoApi = window.crypto
    if (!cryptoApi) return null
    if (typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID()
    if (typeof cryptoApi.getRandomValues !== 'function') return null
    var bytes = cryptoApi.getRandomValues(new Uint8Array(16))
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    var hex = Array.prototype.map
      .call(bytes, function (b) {
        return (b + 0x100).toString(16).slice(1)
      })
      .join('')
    return (
      hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20)
    )
  }

  function consentId() {
    var id = read(CONSENT_ID_KEY)
    if (id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return id
    id = uuid()
    return id && write(CONSENT_ID_KEY, id) ? id : null
  }

  /** The page path with any segment that is not a plain slug recorded as :id. */
  function receiptPath() {
    var segments = window.location.pathname.split('/').map(function (segment) {
      return segment === '' || /^[a-z0-9-]{1,60}$/.test(segment) ? segment : ':id'
    })
    return segments.join('/').slice(0, 300) || '/'
  }

  function sha256Hex(text) {
    var subtle = window.crypto && window.crypto.subtle
    if (!subtle || typeof TextEncoder === 'undefined') return Promise.resolve(null)
    return subtle.digest('SHA-256', new TextEncoder().encode(text)).then(
      function (buffer) {
        return Array.prototype.map
          .call(new Uint8Array(buffer), function (b) {
            return (b + 0x100).toString(16).slice(1)
          })
          .join('')
      },
      function () {
        return null
      }
    )
  }

  /** Fire and forget: the choice is already stored and applied. */
  function sendReceipt(allowMeasurement, method, disclosureText) {
    if (window.location.hostname !== HOST || typeof window.fetch !== 'function') return
    var id = consentId()
    var receiptId = uuid()
    if (!id || !receiptId) return
    // The hub dates a receipt by its arrival, so an old answer is not resent once there is a newer
    // one: it would land last and read as the current choice. The saved time names the choice, in this tab or any other (CLUB-12200).
    var savedAt = read(SAVED_AT_KEY)
    var resend = function (attempt, left) {
      window.setTimeout(function () {
        if (read(SAVED_AT_KEY) === savedAt) attempt(left - 1)
      }, 2000)
    }
    sha256Hex(disclosureText).then(function (digest) {
      if (!digest) return
      var body = JSON.stringify({
        consent_id: id,
        receipt_id: receiptId,
        choices: { measurement: allowMeasurement },
        method: method,
        site: HOST,
        path: receiptPath(),
        disclosure_version: DISCLOSURE_VERSION,
        disclosure_sha256: digest,
      })
      var attempt = function (left) {
        window
          .fetch(RECEIPT_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: body,
            credentials: 'omit',
            keepalive: true,
          })
          .then(
            function (response) {
              if ((response.status === 429 || response.status >= 500) && left > 0) resend(attempt, left)
            },
            function () {
              if (left > 0 && window.navigator.onLine !== false) resend(attempt, left)
            }
          )
      }
      attempt(1)
    })
  }

  // ---- Banner ----

  var banner = null
  var live = null
  var returnFocus = null
  var reopened = false

  function element(tag, attrs, text) {
    var node = document.createElement(tag)
    for (var name in attrs) node.setAttribute(name, attrs[name])
    if (text) node.textContent = text
    return node
  }

  /** Pads the page and its scroll target by the banner's height, so it never covers a focused control. */
  function setClearance() {
    var style = document.documentElement.style
    if (!banner) {
      style.removeProperty('--ck-consent-clearance')
      style.removeProperty('scroll-padding-bottom')
      return
    }
    style.setProperty('--ck-consent-clearance', banner.offsetHeight + 'px')
    style.setProperty('scroll-padding-bottom', banner.offsetHeight + 'px')
  }

  var sizeWatcher = null

  /** Keeps the page's bottom padding equal to the banner's height while it shows. */
  function watchSize() {
    setClearance()
    window.addEventListener('resize', setClearance)
    if (typeof window.ResizeObserver === 'function') {
      sizeWatcher = new window.ResizeObserver(setClearance)
      sizeWatcher.observe(banner)
    }
  }

  function close() {
    if (!banner) return
    if (sizeWatcher) sizeWatcher.disconnect()
    sizeWatcher = null
    banner.parentNode.removeChild(banner)
    banner = null
    document.documentElement.classList.remove('cc-consent-open')
    setClearance()
    window.removeEventListener('resize', setClearance)
    if (returnFocus && document.contains(returnFocus)) returnFocus.focus()
    returnFocus = null
  }

  /** The live region stays in the page from the start, so screen readers announce what is put in it. */
  function addLiveRegion() {
    if (live) return
    live = element('div', { class: 'cc-consent-live', role: 'status', 'aria-live': 'polite' })
    document.body.appendChild(live)
  }

  function saved() {
    addLiveRegion()
    live.textContent = COPY.saved
    window.setTimeout(function () {
      if (live) live.textContent = ''
    }, 2000)
  }

  /** The exact text the visitor saw, for the receipt's hash. */
  function disclosureText(choicesOpen) {
    var lines = [COPY.body]
    if (gpcOn()) lines.push(COPY.gpcNotice)
    if (choicesOpen) {
      lines.push(COPY.necessary.label + ': ' + COPY.necessary.description)
      lines.push(COPY.measurement.label + ': ' + COPY.measurement.description)
    }
    return lines.join('\n')
  }

  function answer(allowMeasurement, method, choicesOpen) {
    var stored = save(allowMeasurement)
    close()
    if (stored) {
      sendReceipt(allowMeasurement, method, disclosureText(choicesOpen))
      saved()
    }
  }

  function open(fromLink) {
    if (banner) return
    reopened = !!fromLink
    returnFocus = fromLink || null
    var current = storedChoice()

    banner = element('section', {
      class: 'cc-consent',
      role: 'dialog',
      'aria-modal': 'false',
      'aria-labelledby': 'cc-consent-title',
    })
    banner.appendChild(element('h2', { id: 'cc-consent-title', class: 'cc-consent-title', tabindex: '-1' }, COPY.title))
    banner.appendChild(element('p', { class: 'cc-consent-body' }, COPY.body))
    if (gpcOn()) banner.appendChild(element('p', { class: 'cc-consent-gpc' }, COPY.gpcNotice))

    var actions = element('div', { class: 'cc-consent-actions' })
    var allow = element('button', { type: 'button', class: 'cc-consent-button' }, COPY.allowAll)
    var necessary = element('button', { type: 'button', class: 'cc-consent-button' }, COPY.onlyNecessary)
    actions.appendChild(allow)
    actions.appendChild(necessary)
    banner.appendChild(actions)

    var toggle = element(
      'button',
      { type: 'button', class: 'cc-consent-link', 'aria-expanded': 'false', 'aria-controls': 'cc-consent-choices' },
      COPY.choices
    )
    banner.appendChild(toggle)

    var choices = element('div', { id: 'cc-consent-choices', class: 'cc-consent-choices' })
    choices.hidden = true
    var necessaryRow = element('div', { class: 'cc-consent-row' })
    var necessaryText = element('p', {})
    necessaryText.appendChild(element('strong', {}, COPY.necessary.label))
    necessaryText.appendChild(document.createTextNode(' ' + COPY.necessary.description))
    necessaryRow.appendChild(necessaryText)
    necessaryRow.appendChild(element('span', { class: 'cc-consent-always' }, COPY.alwaysOn))
    choices.appendChild(necessaryRow)

    var measurementRow = element('div', { class: 'cc-consent-row' })
    var label = element('label', { for: 'cc-consent-measurement' })
    label.appendChild(element('strong', {}, COPY.measurement.label))
    label.appendChild(document.createTextNode(' ' + COPY.measurement.description))
    var checkbox = element('input', { type: 'checkbox', id: 'cc-consent-measurement', name: 'measurement' })
    // Nothing is pre-checked; a reopen shows the stored choice.
    checkbox.checked = current === 'accepted'
    measurementRow.appendChild(label)
    measurementRow.appendChild(checkbox)
    choices.appendChild(measurementRow)

    var saveButton = element('button', { type: 'button', class: 'cc-consent-button' }, COPY.save)
    choices.appendChild(saveButton)
    banner.appendChild(choices)

    function openChoices() {
      choices.hidden = false
      toggle.setAttribute('aria-expanded', 'true')
      toggle.hidden = true
      setClearance()
    }

    allow.addEventListener('click', function () {
      answer(true, 'button', !choices.hidden)
    })
    necessary.addEventListener('click', function () {
      answer(false, 'button', !choices.hidden)
    })
    toggle.addEventListener('click', function () {
      openChoices()
      checkbox.focus()
    })
    saveButton.addEventListener('click', function () {
      answer(checkbox.checked, 'checkbox', true)
    })
    banner.addEventListener('keydown', function (event) {
      // Only a reopen can be dismissed; a first visit needs an answer, and closing is never a yes.
      if (event.key === 'Escape' && reopened) close()
    })

    document.body.appendChild(banner)
    document.documentElement.classList.add('cc-consent-open')
    if (reopened) {
      openChoices()
      banner.querySelector('.cc-consent-title').focus()
    }
    watchSize()
  }

  /** Adds the stylesheet, then calls `ready` once it loads (or fails, or 2s pass). */
  function addStylesheet(ready) {
    var done = false
    var finish = function () {
      if (done) return
      done = true
      ready()
    }
    var link = element('link', { rel: 'stylesheet', href: STYLESHEET, 'data-cc-consent-styles': '' })
    link.addEventListener('load', finish)
    link.addEventListener('error', finish)
    window.setTimeout(finish, 2000)
    document.head.appendChild(link)
  }

  /**
   * The footer link that reopens the banner. It goes after the Svelte app's
   * root, not inside it, so hydration never removes it.
   */
  function addFooterLink() {
    if (document.querySelector('[data-cc-cookie-choices]')) return
    var wrapper = element('p', { class: 'cc-cookie-link' })
    wrapper.appendChild(element('button', { type: 'button', 'data-cc-cookie-choices': '' }, FOOTER_LINK))
    var root = document.getElementById('sapper')
    if (root && root.parentNode) root.parentNode.insertBefore(wrapper, root.nextSibling)
    else document.body.appendChild(wrapper)
  }

  function start() {
    addLiveRegion()
    var choice = storedChoice()
    // The banner waits for its styles, so it never shows unstyled.
    addStylesheet(function () {
      addFooterLink()
      if (choice === null) open(null)
    })
    // Listen on the document, so the link works however the page re-renders.
    document.addEventListener('click', function (event) {
      var target = event.target
      var link = target && target.closest ? target.closest('[data-cc-cookie-choices]') : null
      if (!link) return
      event.preventDefault()
      if (banner) {
        banner.querySelector('.cc-consent-title').focus()
        return
      }
      open(link)
    })

    if (choice === 'accepted') grant()
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
})()
