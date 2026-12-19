import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { handleCallback } from './lib/cloudLlm';

// 云端配置下先兑换 WorkBuddy 登录回调（code/state → 会话），再渲染业务页面，
// 避免各功能页在会话建立前就误判为「未登录」；本地配置会直接跳过。
void handleCallback().catch(() => {}).finally(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});
