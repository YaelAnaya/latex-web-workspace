/** DEV ONLY — "Demo data / Worst case / Empty / One / 1,000 rows" switch, bottom-center. */
import { DATASETS, type Dataset } from './fixtures';
import { currentDataset, setDataset } from './install';

const LABEL: Record<Dataset, string> = { demo: 'Demo data', worst: 'Worst case', empty: 'Empty', one: 'One', huge: '1,000 rows' };

export function DataToggle() {
  const current = currentDataset();
  return (
    <div
      role="group"
      aria-label="Dataset (dev)"
      style={{
        position: 'fixed',
        left: '50%',
        bottom: 36,
        transform: 'translateX(-50%)',
        zIndex: 2147483646,
        display: 'flex',
        gap: 2,
        padding: 3,
        background: '#e5e5e5',
        borderRadius: 8,
        font: '12px -apple-system, BlinkMacSystemFont, sans-serif',
        boxShadow: '0 1px 3px rgb(0 0 0 / 0.15)',
      }}
    >
      {DATASETS.map((d) => (
        <button
          key={d}
          type="button"
          aria-pressed={d === current}
          onClick={() => d !== current && setDataset(d)}
          style={{ border: 0, borderRadius: 6, padding: '4px 10px', cursor: 'pointer', color: '#171717', background: d === current ? '#fff' : 'transparent', boxShadow: d === current ? '0 1px 2px rgb(0 0 0 / 0.12)' : 'none', font: 'inherit' }}
        >
          {LABEL[d]}
        </button>
      ))}
    </div>
  );
}
