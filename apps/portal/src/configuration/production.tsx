import { useState } from 'react';
import { useEditor } from './editor.js';
import { type Device, DeviceSwitch, PreviewWindow, useProducers } from './preview-window.js';

/** The whole portal, as any producer or agency sees it, live or with the unpublished changes. */
export const ProductionPreview = () => {
  const { state } = useEditor();
  const producers = useProducers();
  const [chosen, setChosen] = useState<string | null>(null);
  const [source, setSource] = useState<'live' | 'draft'>('live');
  const [device, setDevice] = useState<Device>('computer');
  const producerId = chosen ?? producers[0]?.id;
  const shown = state.changed ? source : 'live';
  return (
    <div className="stack">
      <h1>Production preview</h1>
      <div className="row between">
        <label className="row">
          <span>View as</span>
          <select
            className="search"
            value={producerId ?? ''}
            onChange={(event) => setChosen(event.target.value)}
          >
            <optgroup label="Producers">
              {producers
                .filter((item) => item.kind === 'PERSON')
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
            </optgroup>
            <optgroup label="Agencies">
              {producers
                .filter((item) => item.kind !== 'PERSON')
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
            </optgroup>
          </select>
        </label>
        <div className="row">
          <div className="switch" role="group" aria-label="Version">
            <button type="button" aria-pressed={shown === 'live'} onClick={() => setSource('live')}>
              Live now
            </button>
            <button
              type="button"
              aria-pressed={shown === 'draft'}
              disabled={!state.changed}
              title={state.changed ? undefined : 'There are no unpublished changes'}
              onClick={() => setSource('draft')}
            >
              With my changes
            </button>
          </div>
          <DeviceSwitch device={device} change={setDevice} />
        </div>
      </div>
      <p className="quiet small">
        Real pages and real records. You can look and ask, but not change anything in a producer's
        name.
      </p>
      {producerId ? (
        <PreviewWindow producerId={producerId} source={shown} device={device} height={760} />
      ) : (
        <p className="note quiet">Add a producer in Operations to see the portal.</p>
      )}
    </div>
  );
};
