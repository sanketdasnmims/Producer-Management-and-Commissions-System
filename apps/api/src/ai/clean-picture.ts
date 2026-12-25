import { type Canvas, type Image, createCanvas } from '@napi-rs/canvas';

/** Small print needs about this width to be read well. More only takes longer. */
export const READ_WIDTH = 2200;
/** Longer than any letter, so only the lines of a form or table are this long. */
const LINE_LENGTH = 110;

const drawn = (image: Image | Canvas, width: number, degrees: number): Canvas => {
  const height = Math.round((image.height * width) / image.width);
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.translate(width / 2, height / 2);
  context.rotate((degrees * Math.PI) / 180);
  context.drawImage(image, -width / 2, -height / 2, width, height);
  return canvas;
};

interface Points {
  /** 1 for ink. */
  readonly ink: Uint8Array;
  /** Brightness with the paper made white everywhere, so a shadow over half the page is gone. */
  readonly even: Uint8Array;
}

const pointsOf = (canvas: Canvas): Points => {
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
  const gray = new Uint8Array(width * height);
  // Sums over everything above and to the left give the average of any square in four steps.
  const across = width + 1;
  const sums = new Float64Array(across * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      const at = y * width + x;
      const value =
        ((data[at * 4] ?? 0) * 77 + (data[at * 4 + 1] ?? 0) * 150 + (data[at * 4 + 2] ?? 0) * 29) >>
        8;
      gray[at] = value;
      row += value;
      sums[(y + 1) * across + x + 1] = (sums[y * across + x + 1] ?? 0) + row;
    }
  }
  const reach = Math.max(8, Math.round(width / 70));
  const ink = new Uint8Array(width * height);
  const even = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const top = Math.max(0, y - reach) * across;
    const bottom = Math.min(height, y + reach + 1) * across;
    for (let x = 0; x < width; x += 1) {
      const left = Math.max(0, x - reach);
      const right = Math.min(width, x + reach + 1);
      const paper =
        ((sums[bottom + right] ?? 0) -
          (sums[top + right] ?? 0) -
          (sums[bottom + left] ?? 0) +
          (sums[top + left] ?? 0)) /
        (((bottom - top) / across) * (right - left));
      const at = y * width + x;
      const part = (gray[at] ?? 0) / paper;
      if (part < 0.82) ink[at] = 1;
      even[at] = Math.min(255, Math.round(part * 270));
    }
  }
  return { ink, even };
};

/** The turn that lines the rows up best: the ink then falls in the fewest, fullest rows. */
const turnOf = (image: Image | Canvas): number => {
  const reduced = drawn(image, 700, 0);
  const score = (degrees: number): number => {
    const small = drawn(reduced, 700, degrees);
    const { ink } = pointsOf(small);
    const { width, height } = small;
    let total = 0;
    for (let y = 1; y < height; y += 1) {
      let change = 0;
      for (let x = 0; x < width; x += 1)
        change += (ink[y * width + x] ?? 0) - (ink[(y - 1) * width + x] ?? 0);
      total += change * change;
    }
    return total;
  };
  const best = (from: number, to: number, step: number): number => {
    let [angle, top] = [0, -1];
    for (let degrees = from; degrees <= to + 1e-9; degrees += step) {
      const found = score(degrees);
      if (found > top) [angle, top] = [degrees, found];
    }
    return angle;
  };
  const near = best(-8, 8, 1);
  return best(near - 0.75, near + 0.75, 0.25);
};

/**
 * Finds the lines of tables and forms. A reader takes them for a picture and skips the cell. A photo is never quite square, so a line may drift by a point or two and still count as one.
 */
const DRIFT = 2;
const linesIn = (ink: Uint8Array, width: number, height: number): Uint8Array => {
  const lines = new Uint8Array(ink.length);
  const follow = (length: number, across: number, step: number, along: number): void => {
    // How much ink lies within the drift of each point, kept up to date from row to row.
    const near = new Uint8Array(length);
    for (let row = -DRIFT; row < across; row += 1) {
      const enters = row + DRIFT;
      const leaves = row - DRIFT - 1;
      for (let at = 0; at < length; at += 1)
        near[at] =
          (near[at] ?? 0) +
          (enters < across ? (ink[enters * along + at * step] ?? 0) : 0) -
          (leaves >= 0 ? (ink[leaves * along + at * step] ?? 0) : 0);
      if (row < 0) continue;
      let start = -1;
      for (let at = 0; at <= length; at += 1) {
        const on = at < length && (near[at] ?? 0) > 0;
        if (on && start < 0) start = at;
        if (!on && start >= 0) {
          if (at - start >= LINE_LENGTH)
            for (let point = start; point < at; point += 1) lines[row * along + point * step] = 1;
          start = -1;
        }
      }
    }
  };
  follow(width, height, 1, width);
  follow(height, width, width, 1);
  return lines;
};

/** Upright, dark on white and without ruled lines: what a photo of a form needs to be read. */
export const cleanPicture = (image: Image | Canvas): Buffer => {
  const canvas = drawn(image, READ_WIDTH, turnOf(image));
  const { width, height } = canvas;
  const { ink, even } = pointsOf(canvas);
  const lines = linesIn(ink, width, height);
  const context = canvas.getContext('2d');
  const picture = context.createImageData(width, height);
  const points = new Uint32Array(picture.data.buffer);
  // Red, green and blue alike, and fully solid.
  for (let at = 0; at < points.length; at += 1)
    points[at] = 0xff000000 + (lines[at] === 1 ? 255 : (even[at] ?? 0)) * 0x010101;
  context.putImageData(picture, 0, 0);
  return canvas.toBuffer('image/png');
};
