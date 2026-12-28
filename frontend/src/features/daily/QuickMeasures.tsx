// 快捷测量按钮：按成员偏好顺序展示，点击后进入对应分段并打开新建表单。
import { Icon } from '../../components/icons';
import { QUICK_META, type QuickSeg } from './QuickShared';

export function QuickMeasures({
  quick,
  onPick,
}: {
  quick: QuickSeg[];
  onPick: (seg: QuickSeg) => void;
}) {
  if (quick.length === 0) {
    return <p className="hint" style={{ margin: 0 }}>当前成员未选择快捷测量项目。可从上方分段切换，或在「设置快捷测量」里重新勾选。</p>;
  }
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 12 }}>
      {quick.map((k) => {
        const meta = QUICK_META[k];
        return (
          <button
            key={k}
            type="button"
            className="btn btn-secondary"
            data-quick-seg={k}
            style={{ justifyContent: 'flex-start', textAlign: 'left', whiteSpace: 'normal', height: 'auto', padding: '12px 14px' }}
            onClick={() => onPick(k)}
          >
            <Icon name="plus" />
            <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
              <b>{meta.label}</b>
              <small style={{ color: 'var(--ink-4)', fontWeight: 400 }}>{meta.hint}</small>
            </span>
          </button>
        );
      })}
    </div>
  );
}
