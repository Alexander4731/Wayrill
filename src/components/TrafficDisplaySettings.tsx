import { oneOf } from '@wayrill/core/xrayJson';
import { useTrafficDisplay } from '../trafficDisplay';

export default function TrafficDisplaySettings() {
  const display = useTrafficDisplay();
  return (
    <fieldset className="traffic-display-settings" aria-label="Traffic display">
      <label>
        Data rate
        <select
          className="text-control"
          aria-label="Data rate units"
          value={display.rate}
          onChange={(e) => {
            if (oneOf(['bits', 'bytes', 'binary'], e.target.value))
              display.set({ rate: e.target.value });
          }}
        >
          <option value="bits">Kilobits per second (kbit/s, Mbit/s…)</option>
          <option value="bytes">Kilobytes per second (kB/s, MB/s…)</option>
          <option value="binary">Kibibytes per second (KiB/s, MiB/s…)</option>
        </select>
      </label>
      <label>
        Data amount
        <select
          className="text-control"
          aria-label="Data amount units"
          value={display.amount}
          onChange={(e) => {
            if (oneOf(['bytes', 'binary'], e.target.value)) display.set({ amount: e.target.value });
          }}
        >
          <option value="bytes">Kilobytes (kB, MB…)</option>
          <option value="binary">Kibibytes (KiB, MiB…)</option>
        </select>
      </label>
      <label>
        Graph style
        <select
          className="text-control"
          value={display.graphStyle}
          onChange={(e) => {
            if (oneOf(['bars', 'sawtooth', 'smooth'], e.target.value))
              display.set({ graphStyle: e.target.value });
          }}
        >
          <option value="bars">Bars</option>
          <option value="sawtooth">Sawtooth</option>
          <option value="smooth">Smooth</option>
        </select>
      </label>
      {display.error && <p role="alert">{display.error}</p>}
    </fieldset>
  );
}
