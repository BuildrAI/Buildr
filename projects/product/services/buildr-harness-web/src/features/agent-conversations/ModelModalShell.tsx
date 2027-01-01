import { forwardRef, useCallback, useImperativeHandle, useState, type ReactNode } from 'react';
import { Alert, Button, Modal, Space, Spin } from 'antd';
import { CloseOutlined } from '@ant-design/icons';
import { resolveModalClose, type ModalAsyncTask } from './model-modal-guard.ts';
import './model-modal.css';

export interface ModelModalShellHandle {
  /** Attempts to close the modal respecting dirty-diff and active async-task protection. */
  requestClose(onConfirmDiscard?: () => void): void;
  /** Runs a dirty-aware in-modal back transition without closing the outer modal. */
  requestGuard(dirty: boolean, onProceed: () => void, label?: string): void;
}

export interface ModelModalShellProps {
  open: boolean;
  title: string;
  subtitle?: string;
  titleBadge?: ReactNode;
  leading?: ReactNode;
  extra?: ReactNode;
  footer?: ReactNode;
  width?: number | string;
  /** Keeps a comfortable min-height across multi-step flows so the frame stays steady. */
  stableFrame?: boolean;
  /** Removes default scroll/padding on the modal body so a child layout can pin its own top/footer around a middle scroll area. */
  flushBody?: boolean;
  dirty?: boolean;
  dirtyDescription?: string;
  asyncTask?: ModalAsyncTask | null;
  closeAriaLabel?: string;
  rootClassName?: string;
  /** Actually closes the modal (and notifies caller if backgrounding an active task). */
  onClose(reason?: 'normal' | 'discard' | 'background'): void;
  onDiscard?(): void;
  onBackgroundTask?(task: ModalAsyncTask): void;
  children: ReactNode;
}

type ConfirmState =
  | { kind: 'dirty'; description: string; onConfirm: () => void }
  | { kind: 'async'; task: ModalAsyncTask; onBackground: () => void };

/**
 * Large centered modal shell for model management.
 * - Clean state: mask click / Escape / × close immediately.
 * - Dirty state (actual diff vs original): intercepts close with explicit continue/discard confirmation.
 * - Active async task: intercepts close with task status and honest background/cancel choices.
 * - Short content hugs naturally with zero dead footer gap; long content scrolls body only.
 */
export const ModelModalShell = forwardRef<ModelModalShellHandle, ModelModalShellProps>(function ModelModalShell({
  open,
  title,
  subtitle,
  titleBadge,
  leading,
  extra,
  footer,
  width = 'min(820px, calc(100vw - 32px))',
  stableFrame = false,
  flushBody = false,
  dirty = false,
  dirtyDescription = '当前有尚未保存的修改。退出将丢失这些修改，是否继续编辑？',
  asyncTask = null,
  closeAriaLabel = '关闭弹窗',
  rootClassName,
  onClose,
  onDiscard,
  onBackgroundTask,
  children,
}: ModelModalShellProps, ref) {
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const attemptClose = useCallback((onConfirmDiscard?: () => void) => {
    if (confirm) return;
    const action = resolveModalClose(dirty, asyncTask);
    if (action === 'close') {
      onClose('normal');
      return;
    }
    if (action === 'confirm-async' && asyncTask) {
      setConfirm({
        kind: 'async',
        task: asyncTask,
        onBackground: () => {
          setConfirm(null);
          onBackgroundTask?.(asyncTask);
          onClose('background');
        },
      });
      return;
    }
    setConfirm({
      kind: 'dirty',
      description: dirtyDescription,
      onConfirm: () => {
        setConfirm(null);
        if (onConfirmDiscard) {
          onConfirmDiscard();
        } else {
          onDiscard?.();
          onClose('discard');
        }
      },
    });
  }, [asyncTask, confirm, dirty, dirtyDescription, onBackgroundTask, onClose, onDiscard]);

  const requestGuard = useCallback((targetDirty: boolean, onProceed: () => void, label?: string) => {
    if (!targetDirty) {
      onProceed();
      return;
    }
    setConfirm({
      kind: 'dirty',
      description: label || dirtyDescription,
      onConfirm: () => {
        setConfirm(null);
        onProceed();
      },
    });
  }, [dirtyDescription]);

  useImperativeHandle(ref, () => ({
    requestClose: attemptClose,
    requestGuard,
  }), [attemptClose, requestGuard]);

  const handleCancelTask = async () => {
    if (confirm?.kind !== 'async' || !confirm.task.onCancel) return;
    setCancelling(true);
    try {
      await confirm.task.onCancel();
      setConfirm(null);
    } finally {
      setCancelling(false);
    }
  };

  return (
    <>
      <Modal
        open={open}
        centered
        width={width}
        closable={false}
        maskClosable
        keyboard={!confirm}
        footer={null}
        destroyOnClose
        className={['model-modal-shell', stableFrame ? 'is-stable-frame' : '', rootClassName].filter(Boolean).join(' ')}
        onCancel={() => attemptClose()}
      >
        <div className="model-modal-header">
          <div className="model-modal-heading">
            {leading}
            <div className="model-modal-title-group">
              <div className="model-modal-title-row">
                <h2>{title}</h2>
                {titleBadge}
              </div>
              {subtitle && <span className="model-modal-subtitle">{subtitle}</span>}
            </div>
          </div>
          <div className="model-modal-header-actions">
            {extra}
            <Button
              type="text"
              size="small"
              aria-label={closeAriaLabel}
              icon={<CloseOutlined />}
              onClick={() => attemptClose()}
            />
          </div>
        </div>

        <div className={`model-modal-scroll${flushBody ? ' is-flush' : ''}`}>
          {asyncTask && (
            <Alert
              className="model-modal-async-banner"
              type="info"
              showIcon
              icon={<Spin size="small" />}
              message={asyncTask.label}
              description={asyncTask.description}
            />
          )}
          {children}
        </div>

        {footer && (
          <div className="model-modal-footer">
            {footer}
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(confirm)}
        centered
        width={420}
        closable={false}
        maskClosable={false}
        keyboard
        zIndex={1100}
        title={confirm?.kind === 'async' ? confirm.task.label : '有未保存的修改'}
        onCancel={() => !cancelling && setConfirm(null)}
        footer={confirm?.kind === 'dirty' ? (
          <Space>
            <Button onClick={() => setConfirm(null)}>继续编辑</Button>
            <Button danger type="primary" onClick={confirm.onConfirm}>放弃修改</Button>
          </Space>
        ) : confirm?.kind === 'async' ? (
          <Space wrap>
            <Button disabled={cancelling} onClick={() => setConfirm(null)}>留在当前页</Button>
            {confirm.task.canCancel && confirm.task.onCancel && (
              <Button danger loading={cancelling} onClick={() => void handleCancelTask()}>
                {confirm.task.cancelLabel || '取消任务'}
              </Button>
            )}
            {confirm.task.canBackground && (
              <Button type="primary" disabled={cancelling} onClick={confirm.onBackground}>
                后台继续
              </Button>
            )}
          </Space>
        ) : null}
      >
        {confirm?.kind === 'dirty' ? (
          <p style={{ margin: 0 }}>{confirm.description}</p>
        ) : confirm?.kind === 'async' ? (
          <p style={{ margin: 0 }}>
            {confirm.task.description}
            {confirm.task.canBackground
              ? ' 你可选择在后台继续执行，稍后在供应商列表中查看进度。'
              : ' 请等待当前操作完成后再关闭。'}
          </p>
        ) : null}
      </Modal>
    </>
  );
});
