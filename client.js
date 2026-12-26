window.__ModuleLoader__.load({
  id: 'dsh-fixed-gateway',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useState } = React;
    const NS = 'fixedGateway';

    const messages = {
      en: {
        summary: '透明代理 — stable address and token',
        navLabel: '透明代理',
        title: 'Gateway settings',
        description: 'Change the stable access token, the listen address, and the port this plugin binds to. Saving the address or port rebinds the gateway listener; DSH itself keeps running.',
        loading: 'Loading settings…',
        unavailable: 'Settings are not available yet. Open this page again in a moment.',
        readOnly: 'This configuration layer is read-only.',
        portLabel: 'Listening port',
        portHint: 'The gateway listens on 127.0.0.1 at this port.',
        hostLabel: 'Listen address',
        hostHint: 'The local address the gateway binds to. 127.0.0.1 is loopback only; 0.0.0.0 listens on all IPv4 interfaces.',
        tokenLabel: 'Access token',
        tokenHint: 'Saved as a secret field in this plugin\'s configuration. The current value is never displayed; leave blank to keep it.',
        tokenPlaceholder: 'Enter a new token, or leave blank to keep the current one',
        show: 'Show',
        hide: 'Hide',
        save: 'Save',
        saving: 'Saving…',
        saved: 'Saved. The gateway is applying the new settings.',
        saveFailed: 'Could not save settings',
        invalidPort: 'Port must be an integer between 1 and 65535.',
        invalidHost: 'Listen address cannot be empty or contain spaces.',
        tokenTooShort: 'The token must be at least 8 characters.',
        noChanges: 'Nothing changed.',
      },
      zh: {
        summary: '透明代理 — 稳定地址与访问 token',
        navLabel: '透明代理',
        title: '网关设置',
        description: '修改对外访问 token，以及插件绑定的监听地址和端口。保存地址或端口后网关会重新绑定监听，DSH 本身不会重启。',
        loading: '正在加载设置…',
        unavailable: '设置暂不可用，请稍后重新打开此页面。',
        readOnly: '当前配置层为只读。',
        portLabel: '监听端口',
        portHint: '网关将在这个端口上监听。',
        hostLabel: '监听地址',
        hostHint: '网关绑定的本机地址。127.0.0.1 仅本机可访问；0.0.0.0 表示监听所有 IPv4 网卡。',
        tokenLabel: '访问 token',
        tokenHint: '以 secret 字段保存在插件配置中，当前值不会回显；留空表示不修改。',
        tokenPlaceholder: '输入新 token，留空表示保持当前值',
        show: '显示',
        hide: '隐藏',
        save: '保存',
        saving: '保存中…',
        saved: '已保存，网关正在应用新设置。',
        saveFailed: '保存设置失败',
        invalidPort: '端口必须是 1 到 65535 之间的整数。',
        invalidHost: '监听地址不能为空，也不能包含空格。',
        tokenTooShort: 'token 至少需要 8 个字符。',
        noChanges: '没有改动。',
      },
    };

    const S = {
      root: {
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
        maxWidth: '620px',
        color: 'var(--dsw-alias-label-primary)',
      },
      title: { margin: 0, fontSize: '16px', fontWeight: 600, lineHeight: '1.4' },
      desc: { margin: '4px 0 0', fontSize: '12px', lineHeight: '1.6', color: 'var(--dsw-alias-label-secondary)' },
      field: { display: 'flex', flexDirection: 'column', gap: '6px' },
      label: { fontSize: '13px', fontWeight: 500 },
      input: {
        boxSizing: 'border-box',
        width: '100%',
        minWidth: 0,
        height: '34px',
        padding: '0 10px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: '13px',
        outline: 'none',
      },
      hint: { margin: 0, fontSize: '12px', lineHeight: '1.5', color: 'var(--dsw-alias-label-secondary)' },
      success: { margin: 0, fontSize: '12px', lineHeight: '1.5', color: 'var(--dsw-alias-state-success-primary)' },
      error: { margin: 0, fontSize: '12px', lineHeight: '1.5', color: 'var(--dsw-alias-state-error-primary)' },
      row: { display: 'flex', alignItems: 'center', gap: '8px' },
      button: {
        height: '34px',
        padding: '0 16px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: '13px',
        fontWeight: 500,
        cursor: 'pointer',
      },
      secondaryButton: {
        height: '34px',
        padding: '0 10px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: '12px',
        cursor: 'pointer',
      },
    };

    function GatewayForm({ form, t, ctx }) {
      const controller = form && typeof form.getSnapshot === 'function' ? form : null;
      const [snapshot, setSnapshot] = useState(() => controller ? controller.getSnapshot() : (form && form.state) || { status: 'loading' });
      useEffect(() => {
        if (!controller) return undefined;
        return controller.subscribe(() => setSnapshot(controller.getSnapshot()));
      }, [controller]);

      const value = snapshot.value || {};
      const [hostDraft, setHostDraft] = useState(value.host === undefined ? '' : String(value.host));
      const [hostDirty, setHostDirty] = useState(false);
      const [portDraft, setPortDraft] = useState(value.port === undefined ? '' : String(value.port));
      const [portDirty, setPortDirty] = useState(false);
      const [tokenDraft, setTokenDraft] = useState('');
      const [showToken, setShowToken] = useState(false);
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState(null);
      const [error, setError] = useState(null);

      useEffect(() => {
        if (!portDirty && snapshot.status === 'ready' && value.port !== undefined) {
          setPortDraft(String(value.port));
        }
      }, [snapshot.status, value.port, portDirty]);

      useEffect(() => {
        if (!hostDirty && snapshot.status === 'ready' && value.host !== undefined) {
          setHostDraft(String(value.host));
        }
      }, [snapshot.status, value.host, hostDirty]);

      const ready = snapshot.status === 'ready';
      const hostEditable = ready && snapshot.writable !== false;
      const portEditable = ready && snapshot.writable !== false;
      const tokenEditable = ready && snapshot.writable !== false;
      const hostChanged = hostDraft.trim() !== String(value.host ?? '');
      const portChanged = Number(portDraft) !== Number(value.port);
      const dirty = hostChanged || portChanged || tokenDraft.length > 0;
      const canSave = !busy && dirty && (hostEditable || portEditable || tokenEditable);

      async function onSave() {
        if (busy) return;
        setNotice(null);
        setError(null);
        const portNumber = Number(portDraft);
        if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
          setError(t('invalidPort'));
          return;
        }
        const hostValue = hostDraft.trim();
        if (!hostValue || /\s/.test(hostValue)) {
          setError(t('invalidHost'));
          return;
        }
        if (tokenDraft.length > 0 && tokenDraft.length < 8) {
          setError(t('tokenTooShort'));
          return;
        }
        if (!hostChanged && !portChanged && tokenDraft.length === 0) {
          setNotice(t('noChanges'));
          return;
        }
        setBusy(true);
        try {
          const ops = [];
          if (hostChanged) ops.push({ op: 'set', path: ['host'], value: hostValue });
          if (portChanged) ops.push({ op: 'set', path: ['port'], value: portNumber });
          if (tokenDraft.length > 0) {
            ops.push({ op: 'set', path: ['accessToken'], value: tokenDraft });
          }
          const saved = controller
            ? await controller.mutate(ops)
            : await form.mutate(ops, snapshot.revision);
          if (!saved) throw new Error(t('saveFailed'));
          if (hostChanged) setHostDirty(false);
          if (portChanged) setPortDirty(false);
          if (tokenDraft.length > 0) setTokenDraft('');
          setNotice(t('saved'));
        } catch (err) {
          setError(err && err.message ? err.message : t('saveFailed'));
        } finally {
          setBusy(false);
        }
      }

      return h('div', { style: S.root },
        h('div', null,
          h('div', { style: S.title }, t('title')),
          h('p', { style: S.desc }, t('description')),
        ),
        !ready && snapshot.status !== 'loading' ? h('p', { style: S.hint }, t('unavailable')) : null,
        ready && snapshot.writable === false ? h('p', { style: S.hint }, t('readOnly')) : null,
        h('label', { style: S.field },
          h('span', { style: S.label }, t('hostLabel')),
          h('input', {
            style: S.input,
            type: 'text',
            value: hostDraft,
            placeholder: '127.0.0.1',
            disabled: busy || !hostEditable,
            'aria-label': t('hostLabel'),
            onChange: (event) => {
              setHostDraft(event.target.value);
              setHostDirty(true);
            },
          }),
          h('p', { style: S.hint }, t('hostHint')),
        ),
        h('label', { style: S.field },
          h('span', { style: S.label }, t('portLabel')),
          h('input', {
            style: S.input,
            type: 'text',
            inputMode: 'numeric',
            value: portDraft,
            disabled: busy || !portEditable,
            'aria-label': t('portLabel'),
            onChange: (event) => {
              setPortDraft(event.target.value);
              setPortDirty(true);
            },
          }),
          h('p', { style: S.hint }, t('portHint')),
        ),
        h('div', { style: S.field },
          h('span', { style: S.label }, t('tokenLabel')),
          h('div', { style: S.row },
            h('input', {
              style: { ...S.input, flex: 1 },
              type: showToken ? 'text' : 'password',
              value: tokenDraft,
              placeholder: t('tokenPlaceholder'),
              autoComplete: 'off',
              disabled: busy || !tokenEditable,
              'aria-label': t('tokenLabel'),
              onChange: (event) => setTokenDraft(event.target.value),
            }),
            h('button', {
              type: 'button',
              style: S.secondaryButton,
              disabled: busy || !tokenEditable,
              onClick: () => setShowToken(!showToken),
            }, showToken ? t('hide') : t('show')),
          ),
          h('p', { style: S.hint }, t('tokenHint')),
        ),
        h('div', null,
          h('button', {
            type: 'button',
            style: S.button,
            disabled: !canSave,
            onClick: onSave,
          }, busy ? t('saving') : t('save')),
        ),
        error ? h('p', { style: S.error, role: 'alert' }, error) : null,
        notice ? h('p', { style: S.success, role: 'status' }, notice) : null,
      );
    }

    function GatewayPage(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key;
      if (props.view === 'summary') return h('span', null, t('summary'));
      let form;
      if (props.ctx && props.ctx.configForms) {
        try { form = props.ctx.configForms.get('fixed-gateway'); } catch { /* fall back to the unavailable message */ }
      }
      if (!form) form = props.form;
      if (!form) return h('p', { style: S.hint }, t('unavailable'));
      return h(GatewayForm, { form, t, ctx: props.ctx });
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, messages), 'fixed-gateway: locale');
        const Page = (props) => h(GatewayPage, { ...props, ctx });
        const t = ctx.locale.bind(NS);
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: 'dsh-fixed-gateway#fixed-gateway',
          locale: NS,
        }, Page));
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'dsh-fixed-gateway',
          order: 70,
          label: () => t('navLabel'),
          locale: NS,
        }, Page));
      },
    };
  },
});
