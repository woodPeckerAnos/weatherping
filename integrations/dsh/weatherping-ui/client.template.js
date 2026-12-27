window.__ModuleLoader__.load({
  id: '@local/weatherping-ui',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useMemo, useRef, useState } = React;
    const ORBS = /*__WEATHERPING_ORBS__*/;
    const GLYPHS = /*__WEATHERPING_GLYPHS__*/;
    const BADGES = /*__WEATHERPING_BADGES__*/;
    const BASE_CSS = /*__WEATHERPING_BASE_CSS__*/;
    const COMPONENT_CSS = /*__WEATHERPING_COMPONENT_CSS__*/;
    const SESSION_CSS = /*__WEATHERPING_SESSION_CSS__*/;
    const LOCALES = /*__WEATHERPING_LOCALES__*/;
    /*__WEATHERPING_UTILS__*/
    /*__WEATHERPING_MARKDOWN__*/
    /*__WEATHERPING_BACKDROP_ENGINE__*/
    const BACKDROPS = /*__WEATHERPING_BACKDROPS__*/;

    const POSITION_KEY = 'weatherping.orb.position.v1';
    const MUTE_KEY = 'weatherping.mutedUntil.v1';
    const SESSION_KEY = 'weatherping.sessionId.v1';
    const MUTE_PATH = '/api/weatherping/mute';
    const TOGGLE_PATH = '/api/weatherping/rule/toggle';
    const PRESET_PATH = '/api/weatherping/preset';
    const STATE_LABELS = {
      standby: 'standby', offline: 'offline', thunderstorm: 'thunderstorm', 'rain-heavy': 'rainHeavy',
      'rain-light': 'rainLight', snow: 'snow', windy: 'windy', 'fog-haze': 'fogHaze',
      cloudy: 'cloudy', 'clear-night': 'clearNight', 'clear-day': 'clearDay',
    };
    const PHASE_LABELS = {
      idle: 'phaseIdle', pending: 'phasePending', announced: 'phaseAnnounced',
      firing: 'phaseFiring', done: 'phaseDone', expired: 'phaseExpired',
    };
    const PHASE_ORDER = ['firing', 'announced', 'pending', 'idle', 'done', 'expired'];

    function remoteValue(result) {
      if (result && typeof result === 'object' && 'ok' in result) {
        if (!result.ok) throw new Error(result.error?.message || 'DSH Remote 调用失败');
        return result.value;
      }
      if (result?.error) throw new Error(result.error.message || result.message || 'DSH Remote 调用失败');
      return result;
    }

    function storedNumber(key) {
      try { return Number(localStorage.getItem(key)) || 0; } catch { return 0; }
    }

    function initialPosition() {
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem(POSITION_KEY) || '{}'); } catch { /* use the safe default */ }
      const side = saved.side === 'left' ? 'left' : 'right';
      const y = Number.isFinite(saved.ratio)
        ? Math.max(12, Math.min(window.innerHeight - 56, saved.ratio * window.innerHeight))
        : Math.max(72, window.innerHeight * .28);
      return { side, x: side === 'right' ? window.innerWidth - 64 : 20, y, ratio: y / window.innerHeight };
    }

    const ICON_ARTWORK = { orb: ORBS, glyph: GLYPHS };
    const ICON_STYLE_LABELS = { orb: 'iconStyleOrb', glyph: 'iconStyleGlyph' };

    function Artwork({ state, badge = false, className = '', iconStyle = DEFAULT_ICON_STYLE }) {
      const id = React.useId().replace(/:/g, '');
      const source = badge ? BADGES[state] : (ICON_ARTWORK[iconStyle] || ORBS)[state];
      const html = useMemo(() => source ? namespaceSvg(source, `wp-${id}`) : '', [source, id]);
      return h('span', { className, 'aria-hidden': true, dangerouslySetInnerHTML: { __html: html } });
    }

    function BellIcon({ muted }) {
      return h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': true },
        h('path', { d: 'M18 9a6 6 0 0 0-12 0c0 7-3 7-3 7h18s-3 0-3-7M10 20h4', strokeLinecap: 'round', strokeLinejoin: 'round' }),
        muted ? h('path', { d: 'M4 4l16 16', strokeLinecap: 'round' }) : null);
    }

    function IconStyleSwitch({ value, onChange, t }) {
      return h('div', { className: 'wp-style-row' },
        h('span', { className: 'wp-style-label' }, t('iconStyle')),
        h('div', { className: 'wp-style-switch', role: 'group', 'aria-label': t('iconStyle') },
          ICON_STYLES.map((style) => h('button', {
            key: style, type: 'button', className: 'wp-style-option',
            'aria-pressed': value === style, onClick: () => onChange(style),
          }, t(ICON_STYLE_LABELS[style])))));
    }

    function Markdown({ text }) {
      const html = useMemo(() => renderMarkdown(text), [text]);
      return h('div', { className: 'wp-md', 'data-row': true, dangerouslySetInnerHTML: { __html: html } });
    }

    /** Enabled rules first, then the most active phase; snapshot order breaks ties. */
    function orderedRules(rules) {
      const rank = (rule) => {
        const index = PHASE_ORDER.indexOf(rule.status);
        return (rule.enabled ? 0 : 100) + (index < 0 ? PHASE_ORDER.indexOf('idle') : index);
      };
      return rules.map((rule, index) => ({ rule, index }))
        .sort((a, b) => rank(a.rule) - rank(b.rule) || a.index - b.index)
        .map((entry) => entry.rule);
    }

    function WeatherOrb({ anchorRef, triggerRef, position, dragging, snapping, motion, alerting, alertText, unread, state, iconStyle, source, tip, popoverOpen, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown, t, children }) {
      const badge = unread || alerting ? 'alert' : source === 'hardware' || source === 'cloud' ? source : null;
      return h('div', {
        ref: anchorRef,
        className: `wp-orb-anchor${dragging ? ' is-dragging' : ''}${snapping ? ' is-snapping' : ''}${popoverOpen ? ' popover-open' : ''}`,
        'data-side': position.side,
        'data-vert': position.y < window.innerHeight * .52 ? 'top' : 'bottom',
        style: { left: `${position.x}px`, top: `${position.y}px` },
      },
        h('div', {
          ref: triggerRef,
          className: `wp-orb-trigger dock-${position.side}${alerting ? ' is-alerting is-pill' : ''}`,
          'data-motion': motion,
          role: 'button', tabIndex: 0,
          'aria-label': `${t('orb')} · ${t(STATE_LABELS[state] || 'standby')}`,
          'aria-expanded': popoverOpen,
          onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown,
        },
          h('span', { className: 'wp-orb-visual' },
            h(Artwork, { state, iconStyle, className: 'wp-orb-art' }),
            badge ? h(Artwork, { state: badge, badge: true, className: 'wp-orb-badge' }) : null),
          h('span', { className: 'wp-alert-text', 'aria-live': 'polite' }, alertText)),
        h('span', { className: 'wp-hover-tip', 'aria-hidden': true }, tip),
        children);
    }

    function RuleSwitch({ rule, pending, onToggle, t, showStatus = false }) {
      const phase = showStatus && rule.enabled && PHASE_LABELS[rule.status] ? rule.status : '';
      return h('div', { className: 'wp-rule-row' },
        h('span', { className: `wp-rule-name${rule.enabled ? '' : ' is-off'}`, title: rule.name }, rule.name),
        phase ? h('span', { className: `wp-rule-status is-${phase}` }, t(PHASE_LABELS[phase])) : null,
        h('button', {
          type: 'button', className: 'wp-switch', role: 'switch', 'aria-checked': rule.enabled,
          'aria-label': `${t('toggle')} ${rule.name}`, disabled: pending,
          onClick: () => onToggle(rule),
        }));
    }

    function WeatherSessionTrigger({ onOpen, t, className = '' }) {
      const [text, setText] = useState('');
      const open = () => { const prompt = text.trim(); setText(''); onOpen(prompt); };
      return h('div', { className: `wp-pop-entry ${className}` },
        h('input', {
          className: 'wp-entry-input', value: text, placeholder: t('quickPlaceholder'),
          'aria-label': t('quickPlaceholder'), onChange: (event) => setText(event.target.value),
          onKeyDown: (event) => { if (shouldSubmitEnter(event)) { event.preventDefault(); open(); } },
        }),
        h('button', { type: 'button', className: 'wp-entry-go', onClick: open }, t('openSession')));
    }

    function WeatherGlancePopover({ snapshot, connected, orbState, iconStyle, onIconStyle, notification, muted, mutePending, rulesPending, controlError, onMute, onToggle, onPreset, onOpenSession, anchorRef, t }) {
      const [expanded, setExpanded] = useState(false);
      const rules = snapshot.activeRules;
      const ordered = orderedRules(rules);
      const active = rules.filter((rule) => rule.enabled).length;
      const cold = !snapshot.configured || rules.length === 0;
      const temperature = snapshot.condition.tempC;
      const anchorRect = anchorRef.current?.getBoundingClientRect();
      const opensDown = (anchorRect?.top ?? 300) < window.innerHeight * .52;
      const available = opensDown
        ? window.innerHeight - (anchorRect?.bottom ?? 0) - 70
        : (anchorRect?.top ?? window.innerHeight) - 70;
      const maxHeight = Math.max(180, Math.min(available, window.innerHeight - 24));
      const compact = available < 420;
      const sourceText = !connected ? t('reconnecting') :
        t(snapshot.sourcePrimary === 'hardware' ? 'localSource' : snapshot.sourcePrimary === 'cloud' ? 'cloudSource' : 'noSource');
      const conditionText = notification ? compactNotification(notification) : !connected ? t('offline') :
        snapshot.stale || orbState === 'offline' ? t('staleData') :
          snapshot.condition.clearingHold ? t('clearingHold') : t(STATE_LABELS[orbState] || 'standby');
      const dotClass = !connected || snapshot.stale || orbState === 'offline' || orbState === 'standby' ? 'is-hold'
        : snapshot.sourcePrimary === 'cloud' ? 'is-cloud' : '';
      const summary = active > 0
        ? `${active} ${t('runningRules')}${rules.length > active ? ` · ${t('total')} ${rules.length}` : ''}`
        : t('allPaused');
      return h('section', { className: `wp-popover${compact ? ' is-compact' : ''}`, 'aria-label': t('glance'), style: { maxHeight: `${Math.floor(maxHeight)}px` } },
        h('div', { className: 'wp-pop-hero' },
          h('div', { className: 'wp-pop-hero-main' },
            h(Artwork, { state: orbState, iconStyle, className: 'wp-pop-orb' }),
            h('div', null,
              h('div', { className: 'wp-pop-temp' }, temperature === undefined ? '—°' : `${Math.round(temperature)}°`),
              h('div', {
                className: 'wp-pop-condition',
                title: notification ? `${notification.title}\n${notification.body}` : undefined,
                'aria-label': notification ? `${notification.title} ${notification.body}` : undefined,
              }, h('span', { className: `wp-src-dot ${dotClass}`, 'aria-hidden': true }),
                h('span', { className: 'wp-pop-condition-text' }, `${conditionText} · ${sourceText}`)))),
          h('button', {
            type: 'button', className: 'wp-snooze', title: muted ? t('unmute') : t('mute'),
            'aria-label': muted ? t('unmute') : t('mute'), 'aria-pressed': muted, disabled: mutePending, onClick: onMute,
          }, h(BellIcon, { muted }), h('span', null, muted ? t('mutedShort') : t('muteShort')))),
        h('hr', { className: 'wp-divider' }),
        cold ? h('div', { className: 'wp-cold-start' },
          h('div', { className: 'wp-cold-step' },
            h('strong', null, snapshot.configured ? t('locationReady') : t('locationMissing')),
            snapshot.configured ? t('locationReadyHint') : t('locationHint'),
            !snapshot.configured ? h('div', null, h('button', { type: 'button', className: 'wp-text-button', onClick: () => onOpenSession(t('locationPrompt')) }, t('setLocation'))) : null),
          h('div', { className: 'wp-cold-step' },
            h('strong', null, t('presetTitle')), t('presetHint'),
            h('div', null, h('button', { type: 'button', className: 'wp-text-button', disabled: rulesPending.has('preset'), onClick: onPreset },
              rulesPending.has('preset') ? t('enabling') : t('enablePreset')))))
          : h('div', { className: 'wp-pop-rules' },
            h('div', { className: 'wp-rule-summary' },
              h('span', null, summary),
              h('button', {
                type: 'button', className: `wp-link-subtle wp-view-toggle${expanded ? ' is-open' : ''}`, 'aria-expanded': expanded,
                onClick: () => setExpanded((value) => !value),
              }, h('span', null, expanded ? t('showLess') : t('viewAll')),
                h('svg', { className: 'wp-chevron', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, 'aria-hidden': true },
                  h('path', { d: 'M6 4l4 4-4 4', strokeLinecap: 'round', strokeLinejoin: 'round' })))),
            h('div', { className: `wp-rule-list${expanded ? ' is-expanded' : ''}` },
              (expanded ? ordered : ordered.slice(0, 2)).map((rule) => h(RuleSwitch, {
                key: rule.id, rule, pending: rulesPending.has(rule.id), onToggle, t, showStatus: expanded,
              })))),
        controlError ? h('div', { className: 'wp-control-error', role: 'status' }, controlError) : null,
        h('hr', { className: 'wp-divider' }),
        h(WeatherSessionTrigger, { onOpen: onOpenSession, t }),
        h(IconStyleSwitch, { value: iconStyle, onChange: onIconStyle, t }));
    }

    function TaskCard({ card, engine, onToggle, pending, t }) {
      const canvasRef = useRef(null);
      useEffect(() => {
        if (!canvasRef.current) return undefined;
        return engine.register(canvasRef.current, card.theme);
      }, [engine, card.theme]);
      const plate = BACKDROPS[card.theme] || BACKDROPS.clear;
      return h('article', { className: `wp-task-card${card.hit ? ' is-hit' : ''}${card.kind === 'evaluation' ? ' is-compact' : ''}`, 'data-row': true, 'data-fx-theme': card.theme },
        h('div', { className: 'wp-card-plate', style: { backgroundImage: `url("${plate}")` }, 'aria-hidden': true }),
        h('div', { className: 'wp-card-scrim', 'aria-hidden': true }),
        h('canvas', { className: 'wp-card-fx', ref: canvasRef, 'aria-hidden': true }),
        h('div', { className: 'wp-card-body' },
          h('div', { className: 'wp-card-head' },
            h('div', { className: 'wp-card-title-wrap' },
              h('span', { className: 'wp-card-title', title: card.name }, card.name),
              card.opTag ? h('span', { className: 'wp-card-op-tag' }, card.opTag) : null),
            h('div', { className: 'wp-card-controls' },
              h('span', { className: `wp-card-pill ${card.status.tone}` }, card.status.text),
              card.canToggle && card.toggleRule ? h('button', {
                type: 'button', className: `wp-mini-switch${card.toggleRule.enabled ? ' on' : ''}`,
                role: 'switch', 'aria-checked': card.toggleRule.enabled,
                'aria-label': `${t('toggle')} ${card.name}`, title: t('toggle'), disabled: pending,
                onClick: () => onToggle(card.toggleRule),
              }) : null)),
          card.condition ? h('div', { className: 'wp-card-cond' }, card.condition) : null,
          card.constraints.length > 0 ? h('div', { className: 'wp-card-meta-lines' }, card.constraints.map((line, index) => h('div', { className: 'wp-card-meta', key: index }, line))) : null,
          card.window ? h('div', { className: 'wp-card-window' }, card.window) : null,
          card.metaLines.length > 0 ? h('div', { className: 'wp-card-meta-lines' }, card.metaLines.map((line, index) => h('div', { className: 'wp-card-meta', key: index }, line))) : null,
          card.guidance.length > 0 ? h('div', { className: 'wp-card-guidance' }, card.guidance.map((line, index) => h('div', { className: 'wp-card-warn', key: index }, line))) : null,
          card.details.length > 0 ? h('details', { className: 'wp-card-details' },
            h('summary', null, h('span', { className: 'wp-chev', 'aria-hidden': true }, '▸'), card.detailsSummary),
            h('div', { className: 'wp-card-details-body' }, card.details.map((line, index) => h('div', { key: index }, line)))) : null));
    }

    function FeedbackLine({ row }) {
      return h('div', { className: `wp-feedback-line is-${row.tone || 'ok'}`, 'data-row': true, role: 'status', 'aria-live': 'polite', 'aria-atomic': true },
        h('span', null, h('span', { className: 'wp-dot-ok', 'aria-hidden': true }), row.text),
        h('span', { className: 'wp-feedback-tag' }, row.tag));
    }

    function WeatherSessionDrawer({ rows, sending, error, input, setInput, onSend, onClose, engine, onToggle, rulesPending, controlError, modelLabel, t }) {
      const bodyRef = useRef(null);
      const inputRef = useRef(null);
      const followOutput = useRef(true);
      useEffect(() => {
        const body = bodyRef.current;
        if (!body || !followOutput.current) return;
        const messageRows = body.querySelectorAll('[data-row]');
        const last = messageRows[messageRows.length - 1];
        // A long answer opens at its first line; short updates keep the tail in view.
        if (last?.classList.contains('wp-md') && last.offsetHeight > body.clientHeight * .7) {
          const top = last.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
          body.scrollTop = Math.max(0, top - 24);
          return;
        }
        body.scrollTop = body.scrollHeight;
      }, [rows, sending]);
      useEffect(() => { if (!sending) inputRef.current?.focus(); }, [sending]);
      return h('aside', { className: 'wp-weather-drawer', 'aria-label': t('sessionTitle') },
        h('header', { className: 'wp-drawer-head' },
          h('div', null, h('div', { className: 'wp-drawer-title' }, t('sessionTitle')), h('div', { className: 'wp-drawer-sub' }, t('sessionSub')),
            modelLabel ? h('div', { className: 'wp-drawer-model', title: modelLabel }, t('sameModel', { model: modelLabel })) : null),
          h('button', { type: 'button', className: 'wp-link-subtle wp-drawer-close', 'aria-label': t('collapse'), onClick: onClose }, t('collapse'))),
        h('div', { className: 'wp-drawer-body', ref: bodyRef, onScroll: (event) => {
          const body = event.currentTarget;
          followOutput.current = body.scrollHeight - body.scrollTop - body.clientHeight < 72;
        } },
          rows.length === 0 ? h('div', { className: 'wp-drawer-empty' }, t('emptySession')) : h('div', { className: 'wp-flat-stream' }, rows.map((turn) =>
            h('section', { key: turn.key, className: 'wp-turn' },
              turn.user ? h('div', { className: 'wp-turn-user' }, turn.user.text) : null,
              turn.items.length > 0 ? h('div', { className: 'wp-turn-assistant' }, turn.items.map((row) => {
                if (row.card) return h(TaskCard, { key: row.key, card: row.card, engine, onToggle, pending: rulesPending.has(row.card.id), t });
                if (row.role === 'feedback') return h(FeedbackLine, { key: row.key, row });
                return h(Markdown, { key: row.key, text: row.text });
              })) : null))),
          sending ? h('div', { className: 'wp-drawer-busy', role: 'status' }, t('thinking')) : null,
          error ? h('div', { className: 'wp-control-error', role: 'alert' }, error) : null,
          controlError ? h('div', { className: 'wp-control-error', role: 'alert' }, controlError) : null),
        h('footer', { className: 'wp-drawer-foot' },
          h('div', { className: 'wp-pop-entry' },
            h('input', {
              ref: inputRef,
              className: 'wp-entry-input', value: input, placeholder: t('sessionPlaceholder'), 'aria-label': t('sessionPlaceholder'),
              disabled: sending, onChange: (event) => setInput(event.target.value),
              onKeyDown: (event) => { if (shouldSubmitEnter(event) && input.trim() && !sending) { event.preventDefault(); onSend(input); } },
            }),
            h('button', { type: 'button', className: 'wp-entry-go', disabled: sending || !input.trim(), onClick: () => onSend(input) }, t('send')))));
    }

    function WeatherRoot({ ctx, t }) {
      const backdropEngine = useMemo(() => new WeatherBackdropEngine({ calmFps: 30 }), []);
      const [snapshot, setSnapshot] = useState(EMPTY_SNAPSHOT);
      const [connected, setConnected] = useState(false);
      const [popoverOpen, setPopoverOpen] = useState(false);
      const [position, setPosition] = useState(initialPosition);
      const [dragging, setDragging] = useState(false);
      const [snapping, setSnapping] = useState(false);
      const [motion, setMotion] = useState(document.hidden ? 'paused' : 'calm');
      const [iconStyle, setIconStyle] = useState(storedIconStyle);
      const [alertText, setAlertText] = useState('');
      const [unread, setUnread] = useState(false);
      const [notificationToReveal, setNotificationToReveal] = useState(null);
      const [mutedUntil, setMutedUntil] = useState(storedNumber(MUTE_KEY));
      const [mutePending, setMutePending] = useState(false);
      const [rulesPending, setRulesPending] = useState(new Set());
      const [controlError, setControlError] = useState('');
      const [drawerOpen, setDrawerOpen] = useState(false);
      const [rows, setRows] = useState([]);
      const [sending, setSending] = useState(false);
      const [sessionRunning, setSessionRunning] = useState(false);
      const [sessionError, setSessionError] = useState('');
      const [drawerInput, setDrawerInput] = useState('');
      const [weatherModel, setWeatherModel] = useState('');
      const anchorRef = useRef(null);
      const triggerRef = useRef(null);
      const dragRef = useRef(null);
      const alertTimer = useRef(null);
      const seenNotifications = useRef(new Set());
      const unreadRef = useRef(false);
      const latestNotification = useRef(null);
      const popoverRef = useRef(false);
      const mutedRef = useRef(mutedUntil);
      const positionRef = useRef(position);
      const sessionRef = useRef(null);
      const unsubscribeSession = useRef(null);
      const pendingSession = useRef(null);
      const snapshotRef = useRef(snapshot);
      snapshotRef.current = snapshot;
      const muted = mutedUntil > Date.now();
      const targetOrb = resolveOrbState(snapshot, connected);
      const [orbState, setOrbState] = useState(targetOrb);
      const temperature = snapshot.condition.tempC;
      const tip = orbState === 'standby' ? t('tipStandby') : [
        temperature === undefined ? '' : `${Math.round(temperature)}°`,
        !connected ? t('reconnecting') : snapshot.stale || orbState === 'offline' ? t('staleData') : t(STATE_LABELS[orbState] || 'standby'),
        muted ? t('mutedShort') : '',
      ].filter(Boolean).join(' ');

      useEffect(() => { popoverRef.current = popoverOpen; }, [popoverOpen]);
      useEffect(() => { if (!popoverOpen) setNotificationToReveal(null); }, [popoverOpen]);
      useEffect(() => { mutedRef.current = mutedUntil; }, [mutedUntil]);
      useEffect(() => { positionRef.current = position; }, [position]);
      useEffect(() => {
        const target = resolveOrbState(snapshot, connected);
        if (target === orbState) return undefined;
        const delay = ['standby', 'offline'].includes(orbState) ? 0 : orbTransitionDelay(target);
        if (!delay) { setOrbState(target); return undefined; }
        const timer = setTimeout(() => setOrbState(target), delay);
        return () => clearTimeout(timer);
      }, [snapshot, connected, orbState]);
      useEffect(() => {
        const visibility = () => setMotion(document.hidden ? 'paused' : 'calm');
        const resize = () => {
          const current = positionRef.current;
          setPosition({ ...current, x: current.side === 'right' ? window.innerWidth - 64 : 20, y: Math.max(16, Math.min(window.innerHeight - 60, current.ratio * window.innerHeight)) });
        };
        document.addEventListener('visibilitychange', visibility);
        window.addEventListener('resize', resize);
        return () => { document.removeEventListener('visibilitychange', visibility); window.removeEventListener('resize', resize); };
      }, []);
      useEffect(() => {
        if (!muted) return undefined;
        const timer = setTimeout(() => setMutedUntil(0), Math.max(0, mutedUntil - Date.now()) + 20);
        return () => clearTimeout(timer);
      }, [mutedUntil, muted]);
      useEffect(() => () => {
        clearTimeout(alertTimer.current);
        unsubscribeSession.current?.();
        sessionRef.current?.release();
        backdropEngine.destroy();
      }, [backdropEngine]);

      const applyMuteState = useCallback((result) => {
        if (result?.desktop !== true || typeof result.mutedUntil !== 'number') return;
        setMutedUntil(result.mutedUntil);
        mutedRef.current = result.mutedUntil;
        try { localStorage.setItem(MUTE_KEY, String(result.mutedUntil)); } catch { /* memory state is enough */ }
      }, []);

      const onIconStyle = useCallback((next) => {
        setIconStyle(next);
        try { localStorage.setItem(ICON_STYLE_KEY, next); } catch { /* memory state is enough */ }
      }, []);

      const onNotification = useCallback((notification) => {
        const key = `${notification.at}|${notification.ruleId}|${notification.title}|${notification.body}`;
        if (seenNotifications.current.has(key)) return;
        seenNotifications.current.add(key);
        latestNotification.current = notification;
        unreadRef.current = true;
        setUnread(true);
        if (popoverRef.current) {
          setNotificationToReveal(notification);
          unreadRef.current = false;
          setUnread(false);
          return;
        }
        if (mutedRef.current > Date.now()) return;
        clearTimeout(alertTimer.current);
        setAlertText(compactNotification(notification));
        alertTimer.current = setTimeout(() => setAlertText(''), 6000);
      }, []);

      useEffect(() => {
        return subscribeWeather({
          onNotification, onConnectionChange: setConnected,
          onReady: () => {
            fetch(MUTE_PATH, { headers: { accept: 'application/json' } })
              .then((response) => (response.ok ? response.json() : null))
              .then((result) => { if (result?.ok) applyMuteState(result); })
              .catch(() => undefined);
          },
          onSnapshot: setSnapshot,
        });
      }, [onNotification, applyMuteState]);

      const togglePopover = useCallback(() => {
        const reveal = unreadRef.current ? latestNotification.current : null;
        clearTimeout(alertTimer.current);
        setAlertText('');
        setControlError('');
        setPopoverOpen((value) => {
          if (!value) {
            unreadRef.current = false;
            setUnread(false);
            if (reveal) setNotificationToReveal(reveal);
          }
          return !value;
        });
      }, []);
      const onPointerDown = (event) => {
        if (event.button !== 0) return;
        const rect = anchorRef.current.getBoundingClientRect();
        dragRef.current = { startX: event.clientX, startY: event.clientY, offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top, moved: false };
        event.currentTarget.setPointerCapture(event.pointerId);
        setSnapping(false);
      };
      const onPointerMove = (event) => {
        const drag = dragRef.current;
        if (!drag) return;
        if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 5) {
          drag.moved = true;
          setDragging(true);
          setPopoverOpen(false);
        }
        if (!drag.moved) return;
        const x = Math.max(12, Math.min(window.innerWidth - 56, event.clientX - drag.offsetX));
        const y = Math.max(12, Math.min(window.innerHeight - 56, event.clientY - drag.offsetY));
        positionRef.current = { ...positionRef.current, x, y, ratio: y / window.innerHeight };
        setPosition(positionRef.current);
      };
      const snapToEdge = () => {
        const current = positionRef.current;
        const side = current.x + 22 > window.innerWidth / 2 ? 'right' : 'left';
        const next = { ...current, side, x: side === 'right' ? window.innerWidth - 64 : 20 };
        positionRef.current = next;
        setPosition(next);
        setDragging(false);
        setSnapping(true);
        try { localStorage.setItem(POSITION_KEY, JSON.stringify({ side, ratio: next.ratio })); } catch { /* position persistence is best effort */ }
      };
      const onPointerUp = (event) => {
        const drag = dragRef.current;
        if (!drag) return;
        dragRef.current = null;
        if (!drag.moved) { togglePopover(); return; }
        snapToEdge();
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      };

      const ensureSession = useCallback(async () => {
        if (sessionRef.current) return sessionRef.current;
        if (pendingSession.current) return pendingSession.current;
        pendingSession.current = (async () => {
          let id = null;
          try { id = localStorage.getItem(SESSION_KEY); } catch { /* no persisted id */ }
          let reference = null;
          if (id) {
            try {
              reference = ctx.sessions.retain(id, { source: 'controllerOperation' });
              await reference.ready;
            } catch {
              reference?.release();
              reference = null;
              try { localStorage.removeItem(SESSION_KEY); } catch { /* stale id is only a local cache */ }
            }
          }
          if (!reference) {
            id = await ctx.sessions.create({ agentPreset: 'weatherping' });
            reference = ctx.sessions.retain(id, { source: 'controllerOperation' });
            await reference.ready;
            try { localStorage.setItem(SESSION_KEY, id); } catch { /* session remains usable in memory */ }
          }
          sessionRef.current = reference;
          return reference;
        })();
        try { return await pendingSession.current; } finally { pendingSession.current = null; }
      }, [ctx]);

      const alignWeatherModel = useCallback(async (reference) => {
        const mainId = ctx.uiSession?.adapter?.current?.getSnapshot?.().key;
        if (!mainId || mainId === reference.sessionId) return;
        const mainDirectory = ctx.modelDirectories?.directoryFor?.(mainId);
        const weatherDirectory = ctx.modelDirectories?.directoryFor?.(reference.sessionId);
        if (!mainDirectory || !weatherDirectory) return;
        const state = await mainDirectory.load();
        const selection = state.current;
        if (!selection) return;
        const model = state.groups?.flatMap((group) => group.models).find((candidate) => candidate.id === selection.model);
        const effort = model?.reasoning?.efforts?.find((candidate) => candidate.id === selection.reasoningEffort)?.name || selection.reasoningEffort;
        const label = `${model?.name || selection.model}${effort ? ` · ${effort}` : ''}`;
        const current = (await weatherDirectory.load()).current;
        if (sameModelSelection(current, selection)) { setWeatherModel(label); return; }
        const result = await weatherDirectory.select(selection);
        if (!result.ok) {
          const message = result.error?.message || result.error?.code || 'selectModel failed';
          throw new Error(t('modelSyncFailed', { message }));
        }
        setWeatherModel(label);
      }, [ctx, t]);

      const refreshRows = useCallback((reference) => {
        try {
          setRows(projectSessionRows(reference.binding.eventSource.getSnapshot().entries, t, snapshotRef.current));
        } catch (error) {
          setSessionError(error instanceof Error ? error.message : String(error));
        }
      }, [t]);

      useEffect(() => {
        if (drawerOpen && sessionRef.current) refreshRows(sessionRef.current);
      }, [snapshot, refreshRows, drawerOpen]);

      const attachSession = useCallback((reference) => {
        unsubscribeSession.current?.();
        const update = () => refreshRows(reference);
        const updateRunning = () => {
          const state = reference.binding.session.getSnapshot();
          setSessionRunning(state.running || state.awaitingFirstTurn || state.pendingSubmissions.length > 0);
          const failure = state.lastAgentError || state.promptError?.error?.message || '';
          if (failure) setSessionError(failure);
        };
        update();
        updateRunning();
        const unsubscribeEvents = reference.binding.eventSource.subscribe(update);
        const unsubscribeState = reference.binding.session.subscribe(updateRunning);
        unsubscribeSession.current = () => { unsubscribeEvents(); unsubscribeState(); };
      }, [refreshRows]);

      useEffect(() => ctx.locale.subscribe(() => {
        if (sessionRef.current) refreshRows(sessionRef.current);
      }), [ctx, refreshRows]);

      const sendWeather = useCallback(async (text) => {
        const prompt = String(text || '').trim();
        if (!prompt || sending) return;
        setSending(true);
        setSessionError('');
        setDrawerInput('');
        try {
          const reference = await ensureSession();
          attachSession(reference);
          await alignWeatherModel(reference);
          remoteValue(await reference.binding.session.prompt([{ type: 'text', text: prompt }], 'queue'));
        } catch (error) {
          setSessionError(error instanceof Error ? error.message : String(error));
          setDrawerInput(prompt);
        } finally { setSending(false); }
      }, [ensureSession, attachSession, sending]);

      const openSession = useCallback(async (prompt) => {
        setPopoverOpen(false);
        setDrawerOpen(true);
        setSessionError('');
        setWeatherModel('');
        if (prompt?.trim()) {
          await sendWeather(prompt);
          return;
        }
        try {
          const reference = await ensureSession();
          attachSession(reference);
          try { await alignWeatherModel(reference); }
          catch (error) { setSessionError(error instanceof Error ? error.message : String(error)); }
        } catch (error) { setSessionError(error instanceof Error ? error.message : String(error)); }
      }, [ensureSession, attachSession, sendWeather]);
      const closeSession = useCallback(() => {
        setDrawerOpen(false);
        unsubscribeSession.current?.();
        unsubscribeSession.current = null;
        setSessionRunning(false);
        triggerRef.current?.focus();
      }, []);

      const onMute = async () => {
        const previousUntil = mutedUntil;
        const nextMuted = !muted;
        const nextUntil = nextMuted ? Date.now() + 3_600_000 : 0;
        setMutedUntil(nextUntil);
        mutedRef.current = nextUntil;
        if (nextMuted) { clearTimeout(alertTimer.current); setAlertText(''); }
        try { localStorage.setItem(MUTE_KEY, String(nextUntil)); } catch { /* memory state is enough */ }
        setMutePending(true);
        try {
          applyMuteState(await callWeatherApi({ path: MUTE_PATH, body: { muted: nextMuted, minutes: 60 } }));
        } catch (error) {
          setMutedUntil(previousUntil);
          mutedRef.current = previousUntil;
          try { localStorage.setItem(MUTE_KEY, String(previousUntil)); } catch { /* rollback remains in memory */ }
          setControlError(`${t('muteFailed')} · ${error instanceof Error ? error.message : String(error)}`);
        } finally { setMutePending(false); }
      };

      const onToggle = async (rule) => {
        setRulesPending((previous) => new Set(previous).add(rule.id));
        setControlError('');
        const enabled = !rule.enabled;
        setSnapshot((previous) => ({ ...previous, activeRules: previous.activeRules.map((item) => item.id === rule.id ? { ...item, enabled } : item) }));
        try { await callWeatherApi({ path: TOGGLE_PATH, body: { id: rule.id, enabled } }); }
        catch (error) {
          setSnapshot((previous) => ({ ...previous, activeRules: previous.activeRules.map((item) => item.id === rule.id ? { ...item, enabled: rule.enabled } : item) }));
          setControlError(error instanceof Error ? error.message : String(error));
        } finally { setRulesPending((previous) => { const next = new Set(previous); next.delete(rule.id); return next; }); }
      };

      const onPreset = async () => {
        setRulesPending((previous) => new Set(previous).add('preset'));
        setControlError('');
        try {
          await callWeatherApi({ path: PRESET_PATH });
        } catch (error) { setControlError(error instanceof Error ? error.message : String(error)); }
        finally { setRulesPending((previous) => { const next = new Set(previous); next.delete('preset'); return next; }); }
      };

      useEffect(() => {
        const outside = (event) => { if (popoverOpen && !anchorRef.current?.contains(event.target)) setPopoverOpen(false); };
        const escape = (event) => {
          if (event.key !== 'Escape') return;
          if (drawerOpen) closeSession();
          else if (popoverOpen) { setPopoverOpen(false); triggerRef.current?.focus(); }
        };
        document.addEventListener('pointerdown', outside);
        document.addEventListener('keydown', escape);
        return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
      }, [popoverOpen, drawerOpen, closeSession]);

      return h('div', { className: 'wp-weather-root' },
        h('style', null, BASE_CSS),
        h('style', null, COMPONENT_CSS),
        h('style', null, SESSION_CSS),
        h(WeatherOrb, {
          anchorRef, triggerRef, position, dragging, snapping, motion, alerting: Boolean(alertText), alertText, unread,
          state: orbState, iconStyle, source: snapshot.sourcePrimary, tip, popoverOpen,
          onPointerDown, onPointerMove, onPointerUp,
          onPointerCancel: () => { if (dragRef.current) { dragRef.current = null; snapToEdge(); } },
          onKeyDown: (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); togglePopover(); } }, t,
        }, popoverOpen ? h(WeatherGlancePopover, {
          snapshot, connected, orbState, iconStyle, onIconStyle, muted, mutePending, rulesPending, controlError,
          onMute, onToggle, onPreset, onOpenSession: openSession, anchorRef, t,
          notification: notificationToReveal,
        }) : null),
        drawerOpen ? h(WeatherSessionDrawer, {
          rows, sending: sending || sessionRunning, error: sessionError, input: drawerInput, setInput: setDrawerInput,
          onSend: sendWeather, onClose: closeSession, engine: backdropEngine, onToggle, rulesPending, controlError, modelLabel: weatherModel, t,
        }) : null);
    }

    return {
      inject: ['slots', 'locale', 'sessions', 'uiSession', 'modelDirectories'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('weatherping', LOCALES), 'weatherping: dictionaries');
        const t = ctx.locale.bind('weatherping');
        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'weatherping-ui', order: 20, label: () => t('orb'),
        }, () => h(WeatherRoot, { ctx, t }))), 'weatherping: orb overlay');
      },
    };
  },
});
