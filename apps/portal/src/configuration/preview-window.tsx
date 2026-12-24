import { type PortalSettings, get } from '@pmc/ui';
import { useQuery } from '@tanstack/react-query';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { SETTINGS_MESSAGE } from '../preview-frame.js';

export interface ProducerChoice {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
}

export const useProducers = (): readonly ProducerChoice[] =>
  useQuery({
    queryKey: ['/producers?search='],
    queryFn: () =>
      get<(ProducerChoice & { status: string; policies: number })[]>('/producers?search='),
    select: (rows) =>
      rows
        .filter((row) => row.status === 'ACTIVE')
        // Someone with business makes a better preview than an empty record.
        .sort(
          (a, b) =>
            Number(b.kind === 'PERSON') - Number(a.kind === 'PERSON') || b.policies - a.policies,
        ),
  }).data ?? [];

export type Device = 'computer' | 'phone';

/** The real portal in a window of its own, scaled to fit, as one producer would see it. */
export const PreviewWindow = ({
  producerId,
  source,
  device,
  settings,
  page = '',
  application = false,
  height,
}: {
  readonly producerId: string;
  readonly source: 'draft' | 'live';
  readonly device: Device;
  /** Sent as it changes, so the window follows the editor. */
  readonly settings?: PortalSettings;
  readonly page?: string;
  readonly application?: boolean;
  readonly height: number;
}) => {
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const natural = device === 'phone' ? 390 : Math.max(1240, width);
  const scale = Math.min(1, width / natural);
  const send = (): void => {
    if (settings) {
      frame.current?.contentWindow?.postMessage(
        { type: SETTINGS_MESSAGE, settings },
        window.location.origin,
      );
    }
  };
  useEffect(send, [settings]);
  const query = new URLSearchParams({
    as: producerId,
    source,
    ...(application ? { application: '1' } : {}),
  });
  return (
    <div ref={box} className="preview-window" style={{ height }}>
      <iframe
        key={`${producerId}-${source}-${application}-${page}`}
        ref={frame}
        title="Portal preview"
        src={`/portal/frame/${page}?${query}`}
        // The page asks for its settings as it starts, so it gets the newest ones a moment later too.
        onLoad={() => {
          send();
          window.setTimeout(send, 400);
        }}
        style={{
          width: natural,
          height: height / scale,
          transform: `scale(${scale})`,
          marginInline: device === 'phone' ? 'auto' : undefined,
        }}
      />
    </div>
  );
};

const useWidth = (box: RefObject<HTMLDivElement | null>): number => {
  const [width, setWidth] = useState(800);
  useEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [box]);
  return width;
};

export const DeviceSwitch = ({
  device,
  change,
}: {
  readonly device: Device;
  readonly change: (device: Device) => void;
}) => (
  <div className="switch" role="group" aria-label="Screen size">
    {(['computer', 'phone'] as const).map((item) => (
      <button key={item} type="button" aria-pressed={device === item} onClick={() => change(item)}>
        {item === 'computer' ? 'Computer' : 'Phone'}
      </button>
    ))}
  </div>
);
