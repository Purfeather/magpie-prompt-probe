(() => {
  const messages = {
    en: {
      title: 'Prompt Probe',
      connecting: 'Connecting to Prompt Probe…',
      remote:
        'Upgrade Magpie for remote plugin services, or forward the service port to this computer over SSH.',
      invalidPort: 'Invalid Prompt Probe service port.',
      failed: 'Could not connect',
      fallback: 'If the page does not open, copy this address into a browser on this computer:',
    },
    'zh-Hans': {
      title: '提示词检测',
      connecting: '正在连接提示词检测服务…',
      remote: '请升级 Magpie 以支持远程插件服务，或将服务器的服务端口通过 SSH 转发到本机。',
      invalidPort: '提示词检测服务端口无效。',
      failed: '连接失败',
      fallback: '如果页面未打开，请将此地址复制到本机浏览器：',
    },
    'zh-Hant': {
      title: '提示詞檢測',
      connecting: '正在連線至提示詞檢測服務…',
      remote: '請升級 Magpie 以支援遠端外掛服務，或透過 SSH 將伺服器的服務連接埠轉送至本機。',
      invalidPort: '提示詞檢測服務連接埠無效。',
      failed: '連線失敗',
      fallback: '如果頁面未開啟，請將此網址複製到本機瀏覽器：',
    },
  };

  let text = messages['zh-Hans'];
  const status = document.getElementById('status');

  function followLanguage(theme) {
    const language = String(theme?.lang || 'zh-Hans')
      .toLowerCase()
      .replaceAll('_', '-');
    const parts = language.split('-');
    const key =
      parts[0] === 'zh'
        ? parts.includes('hant') ||
          (!parts.includes('hans') && parts.some((p) => ['tw', 'hk', 'mo'].includes(p)))
          ? 'zh-Hant'
          : 'zh-Hans'
        : parts[0];
    text = messages[key] || messages.en;
    document.documentElement.lang = messages[key] ? key : 'en';
    document.title = text.title;
    document.getElementById('title').textContent = text.title;
    status.textContent = text.connecting;
  }

  return (async () => {
    const theme = await window.magpie?.ready;
    followLanguage(theme);
    window.magpie?.onTheme?.(followLanguage);
    const config = (await window.magpie?.options?.get?.()) || {};
    const port = Number(config.port ?? 3496);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(text.invalidPort);
    }

    let service = window.magpie?.service;
    let localFallback = '';
    if (!service) {
      const host = String(location.hostname || '')
        .toLowerCase()
        .replace(/^\[|\]$/g, '');
      const local =
        !host ||
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host === '::1' ||
        /^127\./.test(host);
      if (!local) {
        status.textContent = text.remote;
        return;
      }
      service = `http://127.0.0.1:${port}/`;
      localFallback = service;
    }

    const url = new URL(service, location.href);
    url.searchParams.set('uiOrigin', url.origin);
    if (theme) {
      url.searchParams.set('theme', theme.dark ? 'dark' : 'light');
      if (theme.lang) url.searchParams.set('lang', theme.lang);
    }

    const context = window.magpie?.context?.provider;
    if (context?.id) url.searchParams.set('provider', context.id);
    window.magpie?.onAction?.((action) => {
      if (action?.provider?.id) {
        url.searchParams.set('provider', action.provider.id);
        location.replace(url.href);
      }
    });

    if (localFallback) {
      setTimeout(() => {
        status.textContent = text.fallback;
        const field = document.getElementById('service-url');
        field.value = localFallback;
        field.onclick = () => field.select();
        document.getElementById('fallback').hidden = false;
      }, 4000);
    }

    location.replace(url.href);
  })().catch((error) => {
    status.textContent = `${text.failed}: ${String(error?.message || error)}`;
  });
})();
