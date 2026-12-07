export async function blueskyMedia(pageURL) {
  const url = new URL(pageURL);
  if (url.origin !== 'https://bsky.app') return null;
  const path = url.pathname.match(/^\/profile\/([^/]+)\/post\/([a-z2-7]{13})\/?$/i);
  if (!path) return null;
  const actor = decodeURIComponent(path[1]);
  if (!/^(?:[a-z0-9.-]+|did:(?:plc|web):[a-z0-9.:%-]+)$/i.test(actor)) return null;
  const uri = 'at://' + actor + '/app.bsky.feed.post/' + path[2];
  try {
    const params = new URLSearchParams({uri, depth: '0', parentHeight: '0'});
    const response = await fetch('https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?' + params, {
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6000)
    });
    if (!response.ok) return null;
    const post = (await response.json()).thread?.post;
    if (!post || ![post.author?.did, post.author?.handle].includes(actor) ||
        post.uri !== 'at://' + post.author.did + '/app.bsky.feed.post/' + path[2]) return null;
    const embed = post.embed?.$type === 'app.bsky.embed.recordWithMedia#view' ? post.embed.media : post.embed;
    let items = [];
    if (embed?.$type === 'app.bsky.embed.video#view' && embed.playlist) {
      items = [{kind: 'video', url: embed.playlist, thumbnail: embed.thumbnail, format: 'hls', label: '帖子视频'}];
    } else if (embed?.$type === 'app.bsky.embed.images#view' && Array.isArray(embed.images)) {
      items = embed.images.map((image, i) => ({kind: 'image', url: image.fullsize, thumbnail: image.thumb,
        format: '', sourceQuality:'candidate', label: '图片 ' + (i + 1)}));
    }
    return items.length ? {items, title: String(post.record?.text || post.author.handle).slice(0, 120)} : null;
  } catch { return null; } // The rendered page remains available if the public service is offline.
}
