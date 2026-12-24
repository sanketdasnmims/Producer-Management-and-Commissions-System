/** A small set of plain line icons. They repeat what the words beside them say, so they are hidden from screen readers. */
const PATHS = {
  home: 'M4 11 12 4l8 7M6 10v9h12v-9',
  tasks: 'M4 6l1.5 1.5L8 5M4 13l1.5 1.5L8 12M11 7h9M11 14h9M4 20h16',
  people:
    'M9 11a3.2 3.2 0 1 0 0-6.4A3.2 3.2 0 0 0 9 11ZM3 19.5c0-3.2 2.6-5.3 6-5.3s6 2.1 6 5.3M16 5.2a3 3 0 0 1 0 5.6M17.5 14.6c2.2.6 3.5 2.4 3.5 4.9',
  file: 'M7 3.5h7l4 4V20.5H7zM14 3.5v4h4M10 12h5M10 15.5h5',
  money:
    'M3.5 6.5h17v11h-17zM12 14.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2ZM6.5 9.5v5M17.5 9.5v5',
  chart: 'M4 20V4M4 20h16M8 16v-4M12.5 16V8M17 16v-6',
  data: 'M12 9c4 0 7-1.2 7-2.8S16 3.5 12 3.5 5 4.7 5 6.2 8 9 12 9ZM5 6.2v11.6c0 1.5 3 2.7 7 2.7s7-1.2 7-2.7V6.2M5 12c0 1.6 3 2.8 7 2.8s7-1.2 7-2.8',
  gear: 'M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4ZM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M18.4 5.6l-2.2 2.2M7.8 16.2l-2.2 2.2',
  shield: 'M12 3.5 5 6v5.5c0 4.3 2.9 7.5 7 9 4.1-1.5 7-4.7 7-9V6zM9 12l2.2 2.2L15.2 10',
  tree: 'M9 3.5h6v5H9zM3.5 15.5h6v5h-6zM14.5 15.5h6v5h-6zM12 8.5V12M6.5 15.5V12h11v3.5',
  plan: 'M4 5h16v5H4zM4 14h7v5H4zM15 14h5v5h-5z',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM15.5 15.5 20 20',
  down: 'M7 10l5 5 5-5',
  back: 'M19 12H5M11 6l-6 6 6 6',
  mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  note: 'M5 4h14v11l-5 5H5zM14 20v-5h5M8.5 9h7M8.5 12.5h4',
  download: 'M12 4v11M7.5 11 12 15.5 16.5 11M5 20h14',
  menu: 'M4 7h16M4 12h16M4 17h16',
  book: 'M5 4.5h6a2 2 0 0 1 2 2v13a2 2 0 0 0-2-1.5H5zM19 4.5h-4a2 2 0 0 0-2 2v13a2 2 0 0 1 2-1.5h4z',
  scale: 'M12 4v16M8 20h8M5 7h14M5 7l-2.5 6h5zM19 7l-2.5 6h5z',
  spark: 'M12 3.5l1.9 5.6 5.6 1.9-5.6 1.9L12 18.5l-1.9-5.6L4.5 11l5.6-1.9z',
} as const;
export type IconName = keyof typeof PATHS;

export const Icon = ({ name }: { readonly name: IconName }) => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden focusable="false">
    <path d={PATHS[name]} />
  </svg>
);
