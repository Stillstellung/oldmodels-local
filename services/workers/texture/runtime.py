"""Bounded CPU reconstructions of Efros–Leung (1999) and image quilting (2001)."""
import hashlib
import io
import math
from pathlib import Path
import time
import numpy as np
from PIL import Image, ImageOps

MAX_OUTPUT = 128
MAX_SOURCE_BYTES = 10 * 1024 * 1024


def check_deadline(deadline_at):
    if time.time() >= deadline_at:
        raise TimeoutError('Texture synthesis deadline passed')


def integer(value, low, high, name):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f'Invalid {name}')
    return value


def load_source(source, limit=48):
    if isinstance(source, (str, Path)):
        path = Path(source)
        if not path.is_file() or path.is_symlink() or path.stat().st_size > MAX_SOURCE_BYTES:
            raise ValueError('Invalid source image')
        source = path.read_bytes()
    if not isinstance(source, bytes) or not 0 < len(source) <= MAX_SOURCE_BYTES:
        raise ValueError('Invalid source image bytes')
    with Image.open(io.BytesIO(source)) as image:
        if image.format not in ('PNG', 'JPEG', 'WEBP') or image.width * image.height > 4_000_000 or min(image.size) < 16 or getattr(image, 'n_frames', 1) != 1:
            raise ValueError('Expected a single bounded source image, at least 16 pixels per side')
        image = ImageOps.exif_transpose(image).convert('RGB')
        image.thumbnail((limit, limit), Image.Resampling.LANCZOS)
        if min(image.size) < 16:
            raise ValueError('Source aspect ratio is too narrow')
        return np.array(image, dtype=np.uint8), hashlib.sha256(source).hexdigest()


def windows(image, size):
    view = np.lib.stride_tricks.sliding_window_view(image, (size, size), axis=(0, 1))
    return np.moveaxis(view, 2, -1).reshape(-1, size, size, 3)


def candidate_errors(patches, template, mask, deadline_at):
    """Gaussian weighted SSD for pixels, binary overlap SSD for quilting."""
    weights = mask[..., None]
    denominator = float(mask.sum()) * 3
    if denominator <= 0:
        return np.zeros(len(patches), dtype=np.float32)
    errors = np.empty(len(patches), dtype=np.float32)
    for start in range(0, len(patches), 128):
        check_deadline(deadline_at)
        delta = patches[start:start+128] - template
        errors[start:start+128] = np.sum(delta * delta * weights, axis=(1, 2, 3)) / denominator
    return errors


def choose_match(errors, rng, tolerance):
    minimum = float(errors.min())
    choices = np.flatnonzero(errors <= minimum * (1 + tolerance) + 1e-12)
    return int(rng.choice(choices))


def efros_leung(source, output_size, rng, deadline_at, neighborhood=7, tolerance=.1):
    radius = neighborhood // 2
    patches = windows(source.astype(np.float32) / 255, neighborhood)
    centers = windows(source, neighborhood)[:, radius, radius]
    axis = np.arange(neighborhood) - radius
    gaussian = np.exp(-(axis[:, None]**2 + axis[None, :]**2) / (2 * (neighborhood/6.4)**2)).astype(np.float32)
    output = np.zeros((output_size, output_size, 3), dtype=np.uint8)
    filled = np.zeros((output_size, output_size), dtype=bool)
    sy = int(rng.integers(source.shape[0]-2)); sx = int(rng.integers(source.shape[1]-2))
    middle = output_size//2-1
    output[middle:middle+3, middle:middle+3] = source[sy:sy+3, sx:sx+3]
    filled[middle:middle+3, middle:middle+3] = True
    max_error = .3
    while not filled.all():
        check_deadline(deadline_at)
        padded_mask = np.pad(filled, radius)
        counts = np.lib.stride_tricks.sliding_window_view(padded_mask, (neighborhood, neighborhood)).sum(axis=(2, 3))
        adjacent = np.lib.stride_tricks.sliding_window_view(np.pad(filled, 1), (3, 3)).any(axis=(2, 3))
        frontier = np.argwhere(adjacent & ~filled)
        rng.shuffle(frontier)
        frontier = frontier[np.argsort(-(counts[frontier[:, 0], frontier[:, 1]].astype(np.int32)), kind='stable')]
        progress = False
        padded_output = np.pad(output.astype(np.float32)/255, ((radius, radius), (radius, radius), (0, 0)))
        for y, x in frontier:
            check_deadline(deadline_at)
            mask = padded_mask[y:y+neighborhood, x:x+neighborhood] * gaussian
            errors = candidate_errors(patches, padded_output[y:y+neighborhood, x:x+neighborhood], mask, deadline_at)
            index = choose_match(errors, rng, tolerance)
            if errors[index] <= max_error:
                output[y, x] = centers[index]
                filled[y, x] = True
                padded_mask[y+radius, x+radius] = True
                padded_output[y+radius, x+radius] = centers[index].astype(np.float32)/255
                progress = True
        if not progress:
            max_error *= 1.1
    return output


def cut_costs(error, deadline_at):
    """DP cost from each cell to bottom; ties deterministically prefer left."""
    height, width = error.shape
    costs = error.astype(np.float64).copy()
    next_column = np.zeros((height, width), dtype=np.int32)
    for y in range(height-2, -1, -1):
        check_deadline(deadline_at)
        for x in range(width):
            lo, hi = max(0, x-1), min(width, x+2)
            best = lo + int(np.argmin(costs[y+1, lo:hi]))
            costs[y, x] += costs[y+1, best]
            next_column[y, x] = best
    return costs, next_column


def trace_cut(next_column, start_y, start_x):
    path = np.full(next_column.shape[0], -1, dtype=np.int32)
    path[start_y] = start_x
    for y in range(start_y+1, len(path)):
        path[y] = next_column[y-1, path[y-1]]
    return path


def minimum_cut(error, deadline_at):
    costs, links = cut_costs(error, deadline_at)
    return trace_cut(links, 0, int(np.argmin(costs[0])))


def overlap_keep(error, top, left, deadline_at):
    """Old-pixel mask; two overlaps join cuts at their least-cost junction."""
    height, width = error.shape
    keep = np.zeros((height, width), dtype=bool)
    if top and left:
        vc, vl = cut_costs(error[:, :left], deadline_at)
        hc, hl = cut_costs(error[:top, :].T, deadline_at)
        junction = vc[:top, :] + hc[:left, :].T - error[:top, :left]
        y, x = np.unravel_index(np.argmin(junction), junction.shape)
        vertical = trace_cut(vl, y, x)
        horizontal = trace_cut(hl, x, y)
        keep[:y+1, :x+1] = True
        for row in range(y, height): keep[row, :vertical[row]+1] = True
        for col in range(x, width): keep[:horizontal[col]+1, col] = True
    elif left:
        seam = minimum_cut(error[:, :left], deadline_at)
        keep = np.arange(width)[None, :] <= seam[:, None]
    elif top:
        seam = minimum_cut(error[:top, :].T, deadline_at)
        keep = np.arange(height)[:, None] <= seam[None, :]
    return keep


def quilt(source, output_size, rng, deadline_at, patch_size=16, overlap=4, tolerance=.1):
    patches_u8 = windows(source, patch_size)
    patches = patches_u8.astype(np.float32)/255
    output = np.zeros((output_size, output_size, 3), dtype=np.uint8)
    stride = patch_size-overlap
    for y in range(0, output_size, stride):
        for x in range(0, output_size, stride):
            check_deadline(deadline_at)
            height, width = min(patch_size, output_size-y), min(patch_size, output_size-x)
            existing = output[y:y+height, x:x+width].astype(np.float32)/255
            top, left = min(overlap, height) if y else 0, min(overlap, width) if x else 0
            mask = np.zeros((height, width), dtype=np.float32)
            mask[:top, :] = 1; mask[:, :left] = 1
            errors = candidate_errors(patches[:, :height, :width], existing, mask, deadline_at)
            patch = patches_u8[choose_match(errors, rng, tolerance), :height, :width]
            error = np.sum((patch.astype(np.float32)/255-existing)**2, axis=2)
            keep = overlap_keep(error, top, left, deadline_at)
            output[y:y+height, x:x+width] = np.where(keep[..., None], output[y:y+height, x:x+width], patch)
    return output


def synthesize(source, algorithm, seed, deadline_at, output_size=128, neighborhood=7, patch_size=16, overlap=4, tolerance=.1):
    started = time.monotonic()
    integer(seed, 0, 4294967295, 'seed'); integer(output_size, 16, MAX_OUTPUT, 'output size')
    if type(deadline_at) not in (int, float) or not math.isfinite(deadline_at) or not time.time() < deadline_at <= time.time()+180:
        raise ValueError('Invalid deadline')
    integer(neighborhood, 3, 11, 'neighborhood')
    if neighborhood % 2 != 1: raise ValueError('Neighborhood must be odd')
    integer(patch_size, 8, 24, 'patch size'); integer(overlap, 2, patch_size//2, 'overlap')
    if type(tolerance) not in (int, float) or not math.isfinite(tolerance) or not 0 <= tolerance <= .3: raise ValueError('Invalid tolerance')
    if algorithm not in ('efros-leung', 'quilting'): raise ValueError('Unknown texture algorithm')
    check_deadline(deadline_at)
    rgb, source_hash = load_source(source, 48 if algorithm == 'efros-leung' else 64)
    if min(rgb.shape[:2]) < (neighborhood if algorithm == 'efros-leung' else patch_size): raise ValueError('Source is smaller than the neighborhood or patch')
    rng = np.random.default_rng(seed)
    output = efros_leung(rgb, output_size, rng, deadline_at, neighborhood, tolerance) if algorithm == 'efros-leung' else quilt(rgb, output_size, rng, deadline_at, patch_size, overlap, tolerance)
    check_deadline(deadline_at)
    encoded = io.BytesIO(); Image.fromarray(output).save(encoded, format='PNG'); png = encoded.getvalue()
    return png, {'algorithm':algorithm,'fidelity':'reconstruction','seed':seed,'width':output_size,'height':output_size,
        'source_sha256':source_hash,'source_width':rgb.shape[1],'source_height':rgb.shape[0],
        'parameters':{'neighborhood':neighborhood,'tolerance':tolerance} if algorithm=='efros-leung' else {'patch_size':patch_size,'overlap':overlap,'tolerance':tolerance},
        'output_sha256':hashlib.sha256(png).hexdigest(),'output_bytes':len(png),'total_function_seconds':time.monotonic()-started,
        'numpy_version':np.__version__}
