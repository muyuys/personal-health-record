// 通用弹层：复刻老版 js/app.modal.js 的 openModal/closeModal，
// 并补齐无障碍焦点管理（Focus Trap + 焦点还原）、统一确认弹窗 confirm() 与轻提示 toast()。
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { getArchiveIdentity, useArchiveIdentity } from './ArchiveIdentity';
import './Modal.css';

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  /**
   * 确认框中的档案说明行：不传时显示当前成员的真实称呼；
   * 多目标或全部档案的操作可传入明确的说明文字，传 false 可隐藏。
   */
  archiveText?: string | false;
}

export interface ModalCtx {
  openModal: (node: ReactNode, cls?: string) => void;
  closeModal: () => void;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  toast: (msg: string) => void;
}

const Ctx = createContext<ModalCtx | null>(null);

interface ModalState {
  node: ReactNode;
  cls: string;
}

interface ConfirmState {
  opts: ConfirmOptions;
  resolve: (ok: boolean) => void;
}

interface ToastState {
  msg: string;
  visible: boolean;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function isVisibleInModal(el: HTMLElement, container: HTMLElement): boolean {
  if (el.matches(':disabled')) return false;
  let node: HTMLElement | null = el;
  while (node) {
    if (
      node.hasAttribute('hidden') ||
      node.hasAttribute('inert') ||
      node.getAttribute('aria-hidden') === 'true'
    ) {
      return false;
    }
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (node === container) return true;
    node = node.parentElement;
  }
  return true;
}

function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.tabIndex < 0) return false;
    return isVisibleInModal(el, container);
  });
}

// 模块级桥接：允许外部直接 import { confirm, toast } 调用，也支持 useModal() 解构调用
let imperativeConfirm: ((opts: ConfirmOptions) => Promise<boolean>) | null = null;
let imperativeToast: ((msg: string) => void) | null = null;

function confirmArchiveText(opts: ConfirmOptions, currentLabel: string): string {
  if (opts.archiveText === false) return '';
  if (typeof opts.archiveText === 'string') return opts.archiveText.trim();
  return `当前档案：${currentLabel}`;
}

export function confirm(opts: ConfirmOptions): Promise<boolean> {
  if (imperativeConfirm) return imperativeConfirm(opts);
  const archive = confirmArchiveText(opts, getArchiveIdentity().label);
  const text = [opts.title, archive, opts.message].filter(Boolean).join('\n\n');
  return Promise.resolve(window.confirm(text));
}

export function toast(msg: string): void {
  if (imperativeToast) {
    imperativeToast(msg);
  }
}

export function ModalProvider({ children, renderNotice }: { children: ReactNode; renderNotice?: (inModal: boolean) => ReactNode }) {
  const [state, setState] = useState<ModalState | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [toastState, setToastState] = useState<ToastState>({ msg: '', visible: false });
  const archiveIdentity = useArchiveIdentity();
  const modalTitleId = useId().replace(/[^a-zA-Z0-9_-]/g, '') + '-title';
  const confirmTargetText = confirmState
    ? confirmArchiveText(confirmState.opts, archiveIdentity.label)
    : '';

  const modalBoxRef = useRef<HTMLDivElement>(null);
  const confirmBoxRef = useRef<HTMLDivElement>(null);
  const prevModalFocusRef = useRef<HTMLElement | null>(null);
  const prevConfirmFocusRef = useRef<HTMLElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const openModal = useCallback((node: ReactNode, cls = '') => {
    if (!prevModalFocusRef.current && document.activeElement instanceof HTMLElement) {
      prevModalFocusRef.current = document.activeElement;
    }
    setState({ node, cls });
  }, []);

  const closeModal = useCallback(() => {
    setState(null);
  }, []);

  const showConfirm = useCallback((opts: ConfirmOptions): Promise<boolean> => {
    if (document.activeElement instanceof HTMLElement) {
      prevConfirmFocusRef.current = document.activeElement;
    }
    return new Promise<boolean>((resolve) => {
      setConfirmState((prev) => {
        if (prev) prev.resolve(false);
        return { opts, resolve };
      });
    });
  }, []);

  const resolveConfirm = useCallback((ok: boolean) => {
    setConfirmState((prev) => {
      if (prev) prev.resolve(ok);
      return null;
    });
  }, []);

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToastState({ msg, visible: true });
    toastTimerRef.current = window.setTimeout(() => {
      setToastState((prev) => ({ ...prev, visible: false }));
      toastTimerRef.current = null;
    }, 2600);
  }, []);

  useEffect(() => {
    imperativeConfirm = showConfirm;
    imperativeToast = showToast;
    return () => {
      if (imperativeConfirm === showConfirm) imperativeConfirm = null;
      if (imperativeToast === showToast) imperativeToast = null;
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, [showConfirm, showToast]);

  // 常规弹层关闭后还原焦点
  useEffect(() => {
    if (state) return;
    const prev = prevModalFocusRef.current;
    prevModalFocusRef.current = null;
    if (prev && prev.isConnected) {
      prev.focus();
    }
  }, [state]);

  // 确认弹层关闭后还原焦点
  useEffect(() => {
    if (confirmState) return;
    const prev = prevConfirmFocusRef.current;
    prevConfirmFocusRef.current = null;
    if (prev && prev.isConnected) {
      prev.focus();
    }
  }, [confirmState]);

  // 常规弹层自动把标题关联为可访问名称；标题动态切换时同步更新
  useEffect(() => {
    if (!state) return;
    const box = modalBoxRef.current;
    if (!box) return;
    const syncTitle = () => {
      const heading = box.querySelector<HTMLElement>('.modal-head h1, .modal-head h2, .modal-head h3, h1, h2, h3');
      if (!heading) {
        box.removeAttribute('aria-labelledby');
        if (!box.hasAttribute('aria-label')) box.setAttribute('aria-label', '对话框');
        return;
      }
      box.removeAttribute('aria-label');
      if (!heading.id) heading.id = modalTitleId;
      box.setAttribute('aria-labelledby', heading.id);
    };
    syncTitle();
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(syncTitle);
    observer.observe(box, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [state, modalTitleId]);

  const anyOpen = !!(state || confirmState);

  // body overflow hidden + 自动聚焦 + Focus Trap + Esc 关闭
  useEffect(() => {
    if (!anyOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const getActiveContainer = () =>
      confirmState ? confirmBoxRef.current : modalBoxRef.current;

    const raf = window.requestAnimationFrame(() => {
      const container = getActiveContainer();
      if (!container) return;
      if (container.contains(document.activeElement)) return;
      const focusables = getFocusable(container);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        container.focus();
      }
    });

    const onKey = (e: KeyboardEvent) => {
      // 仅在弹层打开时处理 Escape/Tab；不拦截输入法组合、已处理事件或带修饰键的快捷键
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const container = getActiveContainer();
      if (!container) return;
      if (e.key === 'Escape' || e.key === 'Esc') {
        e.preventDefault();
        if (confirmState) {
          resolveConfirm(false);
        } else {
          setState(null);
        }
        return;
      }
      if (e.key !== 'Tab') return;
      const focusables = getFocusable(container);
      if (focusables.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      const index = active ? focusables.indexOf(active) : -1;
      if (e.shiftKey) {
        if (index <= 0) {
          e.preventDefault();
          last.focus();
        }
      } else if (index === -1 || index === focusables.length - 1) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKey);
    return () => {
      window.cancelAnimationFrame(raf);
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', onKey);
    };
  }, [anyOpen, state, confirmState, resolveConfirm]);

  const onOverlay = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) setState(null);
  };

  return (
    <Ctx.Provider value={{ openModal, closeModal, confirm: showConfirm, toast: showToast }}>
      {children}
      {!state && renderNotice?.(false)}
      {state &&
        createPortal(
          <div className="modal-root" onClick={onOverlay}>
            <div
              ref={modalBoxRef}
              className={'modal' + (state.cls ? ' ' + state.cls : '')}
              role="dialog"
              aria-modal="true"
              tabIndex={-1}
              onClick={(e) => e.stopPropagation()}
            >
              {renderNotice?.(true)}
              {state.node}
            </div>
          </div>,
          document.body,
        )}
      {confirmState &&
        createPortal(
          <div className="modal-root modal-root--confirm" onClick={() => resolveConfirm(false)}>
            <div
              ref={confirmBoxRef}
              className="modal modal--confirm"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="confirm-modal-title"
              aria-describedby={[
                confirmState.opts.message ? 'confirm-modal-msg' : '',
                confirmTargetText ? 'confirm-modal-target' : '',
              ].filter(Boolean).join(' ') || undefined}
              tabIndex={-1}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="modal-head">
                <div>
                  <h2 id="confirm-modal-title">{confirmState.opts.title}</h2>
                  {confirmTargetText ? (
                    <p
                      id="confirm-modal-target"
                      className="hint confirm-target"
                      style={{ margin: '2px 0 0', whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}
                    >
                      {confirmTargetText}
                    </p>
                  ) : null}
                  {confirmState.opts.message ? (
                    <p
                      id="confirm-modal-msg"
                      className="confirm-msg"
                      style={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}
                    >
                      {confirmState.opts.message}
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="confirm-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  autoFocus
                  onClick={() => resolveConfirm(false)}
                >
                  {confirmState.opts.cancelText || '取消'}
                </button>
                <button
                  type="button"
                  className={'btn ' + (confirmState.opts.danger ? 'btn-danger' : 'btn-primary')}
                  onClick={() => resolveConfirm(true)}
                >
                  {confirmState.opts.confirmText || '确认'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
      {toastState.msg
        ? createPortal(
            <div
              className={'toast' + (toastState.visible ? ' on' : '')}
              role="status"
              aria-live="polite"
            >
              {toastState.msg}
            </div>,
            document.body,
          )
        : null}
    </Ctx.Provider>
  );
}

export function useModal(): ModalCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('useModal must be inside ModalProvider');
  return c;
}

export function useConfirm() {
  return useModal().confirm;
}

export function useToast() {
  return useModal().toast;
}
