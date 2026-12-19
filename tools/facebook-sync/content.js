(() => {
  if (globalThis.lcccEventSyncInstalled) return;
  globalThis.lcccEventSyncInstalled = true;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const { clean, query } = globalThis.LCCCSelectors;
  const visible = el => !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';

  async function element(selector) {
    const deadline = Date.now() + 12000;
    do {
      const matches = query(document, selector).filter(visible);
      if (matches.length > 1) throw new Error('A Facebook control is ambiguous. Open setup to inspect it.');
      if (matches.length === 1) return matches[0];
      await pause(150);
    } while (Date.now() < deadline);
    throw new Error('A Facebook control has changed or is missing. Open this tab and inspect the form.');
  }

  async function guard(ui) {
    if (location.origin !== 'https://www.facebook.com' || /\/checkpoint|\/login|\/recover|\/two_step_verification/.test(location.pathname)
        || [...document.querySelectorAll('input[name="email"],input[name="pass"],iframe[src*="captcha"]')].some(visible)) {
      throw new Error('Facebook needs your login or verification. Open the sync tab and complete it manually.');
    }
    if (!ui?.authenticatedSelector) throw new Error('Facebook form setup is incomplete.');
    await element(ui.authenticatedSelector);
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!['America/Denver', 'US/Mountain'].includes(timezone)) {
      throw new Error('Set this browser/computer to Mountain Time before syncing club events.');
    }
  }

  const text = el => 'value' in el ? el.value : el.innerText;
  function matchesField(field, actual, expected) {
    const value = clean(actual);
    const target = clean(expected);
    if (field !== 'startTime' && field !== 'endTime') return value === target;
    const minutes = time => {
      const match = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(time);
      if (!match) return NaN;
      const [, hourText, minuteText, period] = match;
      const hour = Number(hourText);
      const minute = Number(minuteText);
      if (minute > 59 || (period ? hour < 1 || hour > 12 : hour > 23)) return NaN;
      return (period ? hour % 12 + (period.toUpperCase() === 'PM' ? 12 : 0) : hour) * 60 + minute;
    };
    return value === target || minutes(value) === minutes(target);
  }
  async function fill(selector, value) {
    const el = await element(selector);
    el.focus();
    if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      if (!document.execCommand('insertText', false, value)) throw new Error('Facebook did not accept the event description.');
    } else {
      let prototype = Object.getPrototypeOf(el);
      while (prototype && !Object.getOwnPropertyDescriptor(prototype, 'value')?.set) prototype = Object.getPrototypeOf(prototype);
      const setter = prototype && Object.getOwnPropertyDescriptor(prototype, 'value').set;
      if (!setter) throw new Error('The Facebook input type has changed.');
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    // Date/time widgets commit their React state on blur, after the input render.
    await pause(150);
    el.blur();
    await pause(250);
  }

  const expand = (template, data) => template.replace(/\{(\w+)\}/g, (_, key) => {
    if (!(key in data)) throw new Error('An event form template field is invalid.');
    return data[key];
  });

  async function steps(list, data, ui) {
    for (const step of list || []) {
      await guard(ui);
      const selector = expand(step.selector, data);
      if (step.ifPresent && !query(document, selector).some(visible)) continue;
      const el = await element(selector);
      if (step.action === 'click') el.click();
      else if (step.action === 'fill') await fill(selector, expand(step.value, data));
      else if (step.action === 'press') {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: step.value, bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keyup', { key: step.value, bubbles: true }));
      }
      await pause(300);
    }
  }

  async function group(selector, groupUrl) {
    const link = await element(selector);
    const href = new URL(link.href, location.href);
    if (`${href.origin}${href.pathname.replace(/\/$/, '')}/` !== groupUrl) throw new Error('This Facebook event belongs to a different group.');
  }

  async function identifyEvent(recipe, action, groupUrl, ui) {
    await group(recipe.groupSelector, groupUrl);
    await steps(recipe.identify, action.data, ui);
    if (!action.adopt && !text(await element(expand(recipe.identitySelector, action.data))).includes(action.data.marker)) {
      throw new Error('This Facebook event has a different calendar reference.');
    }
  }

  const eventLinks = () => [...document.querySelectorAll('a[href]')].filter(link => {
    const url = URL.parse(link.href);
    return visible(link) && url?.origin === location.origin && /^\/events\/\d+\/?$/.test(url.pathname);
  });
  const monthNames = 'January February March April May June July August September October November December'.split(' ');
  const eventListRoot = () => [...document.querySelectorAll('[role="dialog"]')].find(dialog => visible(dialog)
    && (dialog.querySelectorAll('a[href*="/events/"]').length > 1 || /\b(?:Upcoming|Group) events\b/i.test(dialog.getAttribute('aria-label') || '')))
    || document.querySelector('main,[role="main"]') || document.body;
  const controlLabel = control => clean(control.getAttribute('aria-label') || control.getAttribute('title') || control.innerText);
  const eventListControls = () => [...eventListRoot().querySelectorAll('button,a[href],[role="button"]')].filter(visible);
  const headingElements = () => [...eventListRoot().querySelectorAll('h1,h2,h3,[role="heading"]')].filter(visible);
  const listHeadings = () => headingElements().map(el => clean(el.innerText));
  const pageKey = () => {
    const links = eventLinks();
    return JSON.stringify([location.href, listHeadings(), [...new Set(links.map(link => URL.parse(link.href).pathname))],
      eventListControls().filter(control => /^(?:Next|Previous) Events$/i.test(controlLabel(control)))
        .map(control => control.getAttribute('aria-disabled')),
      links.length ? Math.round(links[0].getBoundingClientRect().left) : null]);
  };
  const explicitlyEmpty = () => /\bNo upcoming events\b/i.test(eventListRoot().innerText);

  function captureEventList() {
    return {
      path: location.pathname,
      headings: listHeadings().slice(0, 40),
      text: eventListRoot().innerText.slice(0, 12000),
      controls: eventListControls().slice(-150).map(control => ({
        label: controlLabel(control).slice(0, 240),
        tag: control.tagName,
        role: control.getAttribute('role'),
        disabled: !!control.disabled || control.getAttribute('aria-disabled') === 'true',
        path: URL.parse(control.href)?.origin === location.origin ? URL.parse(control.href).pathname : undefined,
      })),
    };
  }

  async function advanceCalendar(targetMonth, calendarView) {
    const controls = eventListControls();
    const enabled = control => control && !control.disabled && control.getAttribute('aria-disabled') !== 'true';
    const go = control => {
      const address = URL.parse(control.href);
      if (address && (address.origin !== location.origin || !/^\/(?:events(?:\/(?:calendar|going))?|groups\/[^/]+\/events)\/?$/.test(address.pathname))) {
        return { status: 'incomplete' };
      }
      setTimeout(() => {
        control.scrollIntoView({ block: 'nearest' });
        control.click();
      }, 100);
      return { status: 'moved' };
    };
    if (calendarView && /^\/events\/calendar\/?$/.test(location.pathname)) {
      const fullList = controls.find(control => enabled(control) && /^See all$/i.test(controlLabel(control))
        && /^\/events\/going\/?$/.test(URL.parse(control.href)?.pathname));
      if (fullList) return go(fullList);
    }
    const links = eventLinks();
    const lastLink = links.at(-1);
    const groupPagers = controls.filter(control => /^See more group events$/i.test(controlLabel(control)));
    const headings = headingElements();
    const upcomingHeading = headings.find(el => /^Upcoming events$/i.test(clean(el.innerText)));
    const pastHeading = headings.find(el => /^Past events$/i.test(clean(el.innerText)));
    const upcomingPager = groupPagers.find(control => (upcomingHeading
      && (upcomingHeading.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING)
      && (!pastHeading || (pastHeading.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_PRECEDING)))
      || (!upcomingHeading && !pastHeading && groupPagers.length === 1));
    if (enabled(upcomingPager)) return go(upcomingPager);
    const isPager = control => (control.rel === 'next' || /^(?:Next page|(?:See|Show|Load|View) more events)$/i.test(controlLabel(control))
      || (calendarView && /^Next Events$/i.test(controlLabel(control)))
      || (lastLink && /^(?:See|Show|Load|View) more$/i.test(controlLabel(control))
        && (lastLink.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING)
        && !control.closest('article,[role="listitem"],[role="dialog"]')));
    const more = controls.find(control => enabled(control) && isPager(control));
    if (more) return go(more);

    const displayedMonth = calendarView && listHeadings()
      .map(heading => /^([A-Z][a-z]+)\s+(\d{4})$/.exec(heading))
      .find(match => match && monthNames.includes(match[1]));
    if (displayedMonth) {
      const [, month, year] = displayedMonth;
      const displayed = `${year}-${String(monthNames.indexOf(month) + 1).padStart(2, '0')}`;
      if (displayed !== targetMonth) {
        const direction = displayed < targetMonth ? /^(?:Next|Next month)$/i : /^(?:Previous|Previous month)$/i;
        const monthControl = controls.find(control => enabled(control) && direction.test(controlLabel(control)));
        return monthControl ? go(monthControl) : { status: 'incomplete' };
      }
    }

    if ([...document.querySelectorAll('[role="progressbar"],[aria-busy="true"]')].some(visible)) return { status: 'incomplete' };
    if (!calendarView && !upcomingPager && groupPagers.some(control => enabled(control)
      && (!pastHeading || (pastHeading.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_PRECEDING)))) {
      return { status: 'incomplete' };
    }
    const monthControls = calendarView && controls.some(control => /^(?:Next|Previous) month$/i.test(controlLabel(control)));
    return { status: (links.length || explicitlyEmpty()) && (!monthControls || displayedMonth) ? 'end' : 'incomplete' };
  }

  async function handle(message) {
    const { ui, action, groupUrl, fields } = message;
    if (message.command === 'inspect') {
      return [...document.querySelectorAll('input,textarea,button,[role],[contenteditable="true"]')].filter(visible).map(el => ({
        tag: el.tagName, id: el.id, role: el.getAttribute('role'), label: el.getAttribute('aria-label'),
        labels: [...(el.labels || [])].map(label => clean(label.innerText)),
        placeholder: el.getAttribute('placeholder'), text: el.matches('input,textarea,[contenteditable]') ? '' : el.innerText?.slice(0, 120),
      })).slice(0, 300);
    }
    await guard(ui);
    if (message.command === 'calendar-links') {
      if (message.previousKey) {
        for (let attempt = 0; attempt < 12 && pageKey() === message.previousKey; attempt++) await pause(250);
      }
      for (let attempt = 0; attempt < 20 && !eventLinks().length && !explicitlyEmpty(); attempt++) await pause(500);
      const links = eventLinks().filter(link => {
        const title = clean(message.title);
        const labels = [link.innerText, link.getAttribute('aria-label'), link.closest('article,[role="listitem"]')?.innerText,
          link.parentElement?.parentElement?.innerText];
        return labels.some(label => clean(label).includes(title));
      }).map(link => link.href);
      return { links, key: pageKey(), capture: captureEventList() };
    }
    if (message.command === 'calendar-next') return advanceCalendar(message.targetMonth, message.calendarView);
    if (message.command === 'match-calendar-event') {
      const recipe = ui.update;
      const reference = expand(recipe.identitySelector, action.data);
      if (!query(document, reference).some(visible)) await steps(recipe.identify, action.data, ui);
      if (!query(document, reference).some(visible)) return { matches: false };
      await group(recipe.groupSelector, groupUrl);
      return { matches: true };
    }
    const recipe = ui[action.kind];
    if (message.command === 'update-link') {
      await identifyEvent(recipe, action, groupUrl, ui);
      return { url: (await element(recipe.open[0].selector)).href };
    }
    if (message.command === 'prepare' || message.command === 'prepare-edit') {
      if (message.command === 'prepare') {
        if (action.kind !== 'create') await identifyEvent(recipe, action, groupUrl, ui);
        await steps(recipe.open, action.data, ui);
      } else if (!location.pathname.startsWith('/events/edit/')) {
        throw new Error('Facebook did not open the event edit form.');
      }
      if (action.kind !== 'cancel') {
        if (recipe.formGroupSelector && !clean(text(await element(recipe.formGroupSelector))).includes(recipe.formGroupText)) {
          throw new Error('This Facebook form belongs to a different group.');
        }
        for (const field of fields) {
          if (matchesField(field, text(await element(recipe.fields[field])), action.data[field])) continue;
          await fill(recipe.fields[field], action.data[field]);
          await steps(recipe.afterFill?.[field], action.data, ui);
        }
        const zones = query(document, recipe.timeZoneSelector).filter(visible);
        if (!zones.length || zones.some(el => clean(text(el)) !== clean(expand(recipe.timeZoneText, action.data)))) {
          throw new Error('Facebook is not showing the configured Mountain Time zone.');
        }
        for (const field of fields) {
          if (!matchesField(field, text(await element(recipe.fields[field])), action.data[field])) {
            throw new Error(`Facebook rejected ${field}; the event was not submitted.`);
          }
        }
      } else if (recipe.cancelChoiceSelector && !(await element(recipe.cancelChoiceSelector)).checked) {
        throw new Error('Facebook has not selected cancellation. The event was not submitted.');
      }
      return { prepared: true };
    }
    if (message.command === 'submit') {
      const el = await element(message.selector);
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') throw new Error('Facebook has disabled the submit button.');
      // Reply before a navigation destroys the content script. Never retry an uncertain click.
      setTimeout(() => el.click(), 100);
      return { queued: true };
    }
    if (message.command === 'verification-link') {
      await group(recipe.groupSelector, groupUrl);
      return { url: (await element(recipe.read[0].selector)).href };
    }
    if (message.command === 'verify' || message.command === 'verify-readback') {
      if (message.command === 'verify') {
        await group(recipe.groupSelector, groupUrl);
        await steps(recipe.read, action.data, ui);
      } else if (!location.pathname.startsWith('/events/edit/')) {
        throw new Error('Facebook did not open the event edit form for verification.');
      }
      if (action.kind === 'cancel') {
        const status = clean(text(await element(recipe.cancelledSelector)));
        if (recipe.cancelledText === 'cancelled-status' ? !/^(?:event )?cancel(?:ed|led)$/i.test(status) : status !== clean(recipe.cancelledText)) throw new Error('Facebook did not confirm cancellation.');
      } else {
        for (const field of fields) {
          let control;
          try { control = await element(recipe.verify[field]); }
          catch (error) { throw new Error(`Saved Facebook ${field} could not be read. ${error.message}`); }
          if (!matchesField(field, text(control), action.data[field])) throw new Error(`Saved Facebook ${field} differs from the calendar.`);
        }
      }
      return { verified: true };
    }
    throw new Error('Unknown sync command.');
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || message.scope !== 'lccc-event-sync') return;
    handle(message).then(value => respond({ ok: true, value }), error => {
      const safe = /^(A Facebook|Facebook |Set this|This Facebook|An event|The Facebook|Saved Facebook)/.test(error.message);
      respond({ ok: false, error: safe ? error.message : 'The Facebook form changed. Open the sync tab and inspect it.' });
    });
    return true;
  });
})();
