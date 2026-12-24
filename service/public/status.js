/*
 * Keeps an open status page true: it fetches the page again every minute and swaps in what changed,
 * says so when it can't, and shows the day or hour under the pointer. The page is complete without it.
 */
;(function () {
  'use strict'

  var EVERY = 60 * 1000
  var OLD = 5 * 60 * 1000
  var main = document.getElementById('main')
  var live = document.getElementById('live')
  var fetchedAt = Date.now()
  var busy = false

  // ---- Staying current ----

  function words(ms) {
    var seconds = Math.max(0, Math.round(ms / 1000))
    if (seconds < 60) return seconds + (seconds === 1 ? ' second' : ' seconds')
    var minutes = Math.round(seconds / 60)
    if (minutes < 60) return minutes + (minutes === 1 ? ' minute' : ' minutes')
    var hours = Math.floor(minutes / 60)
    return hours + (hours === 1 ? ' hour' : ' hours')
  }

  // The server's clock at the last fetch, so a phone with a wrong clock still reads right.
  var skew = 0

  function tick() {
    var now = Date.now() + skew
    document.querySelectorAll('[data-ago]').forEach(function (node) {
      node.textContent = words(now - Date.parse(node.dateTime)) + ' ago'
    })
  }

  function offline(show) {
    var note = document.getElementById('offline')
    if (!show) {
      if (note) note.remove()
      return
    }
    if (note) return
    note = document.createElement('p')
    note.id = 'offline'
    note.className = 'offline'
    note.setAttribute('role', 'status')
    note.textContent = 'This page can’t update right now, so it may be out of date. Check your connection.'
    main.prepend(note)
  }

  function answer(root) {
    var h1 = root.querySelector('h1')
    return h1 ? h1.textContent.trim() : ''
  }

  function refresh() {
    if (busy) return
    busy = true
    var request = new AbortController()
    var timer = setTimeout(function () {
      request.abort()
    }, 15000)
    fetch(window.location.pathname, { cache: 'no-store', signal: request.signal })
      .then(function (response) {
        // 503 is the page that says it can't confirm, which is an answer too.
        if (!response.ok && response.status !== 503) throw new Error(String(response.status))
        var date = Date.parse(response.headers.get('date') || '')
        if (date) skew = date - Date.now()
        return response.text()
      })
      .then(function (text) {
        var next = new DOMParser().parseFromString(text, 'text/html')
        var fresh = next.getElementById('main')
        if (!fresh) throw new Error('not a status page')
        fetchedAt = Date.now()
        offline(false)
        swap(next, fresh)
      })
      .catch(function () {
        if (Date.now() - fetchedAt > OLD) offline(true)
      })
      .finally(function () {
        clearTimeout(timer)
        busy = false
        tick()
      })
  }

  function swap(next, fresh) {
    var before = answer(main)
    var after = answer(fresh)
    // Keep the reader's place: the same link has the focus after the swap.
    var focused = document.activeElement
    var href = focused && main.contains(focused) ? focused.getAttribute('href') : null
    hideTip()
    document.documentElement.classList.toggle('refreshed', before === after)
    main.replaceChildren.apply(main, Array.from(fresh.childNodes))
    document.title = next.title
    document.body.className = next.body.className
    if (href) {
      var same = main.querySelector('a[href="' + CSS.escape(href) + '"]')
      if (same) same.focus({ preventScroll: true })
    }
    if (before !== after && live) live.textContent = after
  }

  setInterval(function () {
    if (document.hidden) return
    if (Date.now() - fetchedAt >= EVERY) refresh()
    else tick()
  }, 10 * 1000)
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && Date.now() - fetchedAt >= EVERY / 2) refresh()
  })
  window.addEventListener('online', refresh)
  tick()

  // ---- The day or hour under the pointer ----

  var tip = null
  var cursor = null

  function hideTip() {
    if (tip) tip.remove()
    if (cursor) cursor.remove()
    tip = cursor = null
  }

  function showTip(title, text, x, top) {
    if (!tip) {
      tip = document.createElement('div')
      tip.className = 'tip'
      tip.setAttribute('aria-hidden', 'true')
      tip.appendChild(document.createElement('strong'))
      tip.appendChild(document.createElement('span'))
      document.body.appendChild(tip)
    }
    tip.firstChild.textContent = title
    tip.lastChild.textContent = text
    var half = tip.offsetWidth / 2
    var left = Math.min(Math.max(x, half + 8), document.documentElement.clientWidth - half - 8) - half
    var above = top - tip.offsetHeight - 8
    var y = above > 4 ? above : top + 44
    tip.style.transform =
      'translate(' + Math.round(left + window.scrollX) + 'px,' + Math.round(y + window.scrollY) + 'px)'
  }

  function overStrip(strip, event) {
    var days = strip.dataset.days.split(',')
    var box = strip.firstElementChild.getBoundingClientRect()
    var share = (event.clientX - box.left) / box.width
    var index = Math.min(days.length - 1, Math.max(0, Math.floor(share * days.length)))
    var date = new Date(Date.parse(strip.dataset.from + 'T00:00:00Z') + index * 86400000)
    var title = date.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric' })
    var down = Number(days[index])
    var text = down < 0 ? 'Not watched yet' : down === 0 ? 'No outage' : 'Down for ' + words(down * 60000)
    var bounds = strip.getBoundingClientRect()
    showTip(title, text, box.left + ((index + 0.5) / days.length) * box.width, bounds.top)
  }

  function overChart(chart, event) {
    var hours = chart.dataset.hours.split(',').map(function (pair) {
      return pair.split(':').map(Number)
    })
    var plot = chart.querySelector('.plot')
    var box = plot.getBoundingClientRect()
    var first = hours[0][0]
    var span = hours[hours.length - 1][0] - first
    var at = first + ((event.clientX - box.left) / box.width) * span
    var near = hours.reduce(function (a, b) {
      return Math.abs(b[0] - at) < Math.abs(a[0] - at) ? b : a
    })
    var x = ((near[0] - first) / span) * box.width
    if (!cursor) {
      cursor = document.createElement('div')
      cursor.className = 'cursor'
      plot.appendChild(cursor)
    }
    cursor.style.left = x + 'px'
    var options = { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }
    showTip(near[1] + ' ms', new Date(near[0]).toLocaleTimeString('en-US', options) + ' PT', box.left + x, box.top + 32)
  }

  function point(event) {
    var target = event.target.closest ? event.target.closest('.strip, .chart') : null
    if (!target) hideTip()
    else if (target.matches('.strip')) overStrip(target, event)
    else overChart(target, event)
  }

  document.addEventListener('pointermove', point, { passive: true })
  document.addEventListener('pointerdown', point, { passive: true })
  document.addEventListener('scroll', hideTip, { passive: true })
  document.documentElement.addEventListener('pointerleave', hideTip)

  // A strip sits above its row's link, so a click on it still opens the service.
  document.addEventListener('click', function (event) {
    var strip = event.target.closest ? event.target.closest('.row .strip') : null
    if (strip && event.detail) strip.parentNode.querySelector('a').click()
  })
})()
