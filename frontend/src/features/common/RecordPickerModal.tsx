// 「记一笔」类型选择弹层：首页页头主 CTA 唤起，三选一分流。
import { Icon } from '../../components/icons';
import { useModal } from '../../components/Modal';
import { useReportModal } from '../reports/ReportModal';

interface Props {
  onPickVisit: () => void;
  onPickReport: () => void;
  onPickDaily: () => void;
  close: () => void;
}

export function RecordPickerModal({ onPickVisit, onPickReport, onPickDaily, close }: Props) {
  return (
    <>
      <div className="modal-head">
        <div>
          <h2>记一笔</h2>
          <p>选择这次要记录的内容，以后随时可以补充</p>
        </div>
        <button className="modal-close" type="button" aria-label="关闭" onClick={close}>
          <Icon name="close" />
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-3)' }}>
        <button
          className="quick-card quick-card--accent"
          type="button"
          style={{ width: '100%', textAlign: 'left', minHeight: 72 }}
          onClick={onPickVisit}
        >
          <span className="qc-icon"><Icon name="plus" /></span>
          <span className="qc-body">
            <span className="qc-title">一次就诊</span>
            <span className="qc-desc">记录就诊日期、经过、诊断与医嘱</span>
          </span>
        </button>

        <button
          className="quick-card"
          type="button"
          style={{ width: '100%', textAlign: 'left', minHeight: 72 }}
          onClick={onPickReport}
        >
          <span className="qc-icon"><Icon name="file" /></span>
          <span className="qc-body">
            <span className="qc-title">一份报告</span>
            <span className="qc-desc">上传化验单或检查原件，可识别结构化指标</span>
          </span>
        </button>

        <button
          className="quick-card"
          type="button"
          style={{ width: '100%', textAlign: 'left', minHeight: 72 }}
          onClick={onPickDaily}
        >
          <span className="qc-icon"><Icon name="pulse" /></span>
          <span className="qc-body">
            <span className="qc-title">日常数据</span>
            <span className="qc-desc">体重、血压、心率、症状与睡眠</span>
          </span>
        </button>
      </div>

      <div className="form-actions" style={{ marginTop: 'var(--sp-4)', justifyContent: 'flex-end' }}>
        <button className="btn btn-secondary" type="button" onClick={close}>
          取消
        </button>
      </div>
    </>
  );
}

export function useRecordPickerModal(go: (to: string) => void, onReportSaved?: () => void) {
  const { openModal, closeModal } = useModal();
  const openReport = useReportModal();

  return () => {
    openModal(
      <RecordPickerModal
        close={closeModal}
        onPickVisit={() => {
          closeModal();
          go('new-visit');
        }}
        onPickReport={() => {
          closeModal();
          openReport({ mode: 'edit', onSaved: onReportSaved });
        }}
        onPickDaily={() => {
          closeModal();
          go('daily');
        }}
      />,
    );
  };
}
