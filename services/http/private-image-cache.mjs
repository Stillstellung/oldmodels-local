// Every reuse is authenticated and revalidated; shared caches must never store images.
export function imageValidators(header, suffix = '') {
  if (typeof suffix !== 'string' || !/^(?:-[a-z0-9-]+)?$/.test(suffix)) throw new TypeError('Invalid ETag suffix');
  const pattern = suffix ? new RegExp(`^"([a-f0-9]{64})${suffix.replaceAll('-', '\\-')}"$`) : /^"([a-f0-9]{64})"$/;
  return (header ?? '').split(',').map(value => value.trim().replace(/^W\//, ''))
    .map(value => {
      if (value === '*') return '*';
      const match = pattern.exec(value);
      return match ? match[1] : null;
    })
    .filter(Boolean);
}

export function privateImageResponse(image, filename, { mediaType = 'image/png', etagSuffix = '' } = {}) {
  return new Response(image.bytes === null ? null : new Uint8Array(image.bytes), {
    status: image.bytes === null ? 304 : 200,
    headers: {
      'Cache-Control': 'private, no-cache, max-age=0, must-revalidate',
      Vary: 'Cookie, Authorization',
      ETag: `"${image.sha256}${etagSuffix}"`,
      'Content-Type': mediaType,
      'Content-Disposition': `inline; filename="${filename}"`,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
