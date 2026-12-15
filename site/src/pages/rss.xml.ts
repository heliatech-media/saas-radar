import { getCollection } from 'astro:content';

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export async function GET() {
  const blogPosts = await getCollection('blog');
  const reviews = await getCollection('reviews');
  const repos = await getCollection('repos');
  const baseUrl = 'https://heliatech.online';

  type FeedItem = {
    title: string;
    description: string;
    url: string;
    date: Date;
    category: string;
    imageUrl: string;
  };

  const items: FeedItem[] = [];

  for (const post of blogPosts) {
    const img = (post.data.image || `/images/blog/${post.data.tool_slug || 'cursor'}.png`).replace(/\.svg$/, '.png');
    items.push({
      title: post.data.title,
      description: post.data.description,
      url: `${baseUrl}/blog/${post.slug}/`,
      date: new Date(post.data.date || '2026-11-01'),
      category: post.data.category || 'SaaS Intelligence',
      imageUrl: img.startsWith('http') ? img : `${baseUrl}${img}`,
    });
  }

  for (const r of reviews) {
    items.push({
      title: `${r.data.name} Review 2026: Benchmarks, Pricing & ROI`,
      description: r.data.tagline || r.data.summary,
      url: `${baseUrl}/reviews/${r.slug}/`,
      date: new Date((r.data as any).created_at || '2026-11-01'),
      category: r.data.category || 'Software Reviews',
      imageUrl: `${baseUrl}/images/blog/${r.slug}.png`,
    });
  }

  for (const repo of repos) {
    items.push({
      title: `${(repo.data as any).name || repo.slug} Open-Source Architecture Teardown`,
      description: (repo.data as any).tagline || (repo.data as any).summary || 'GitHub SaaS Radar architecture analysis.',
      url: `${baseUrl}/repos/${repo.slug}/`,
      date: new Date((repo.data as any).updated_at || '2026-11-18'),
      category: 'GitHub SaaS Radar',
      imageUrl: `${baseUrl}/images/blog/cursor.png`,
    });
  }

  items.sort((a, b) => b.date.getTime() - a.date.getTime());
  const topItems = items.slice(0, 60);
  const buildDate = new Date().toUTCString();

  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>HeliaTech Media — Software Benchmarks, AI Tools &amp; Architecture Radar</title>
    <link>${baseUrl}/</link>
    <description>Independent software intelligence, empirical SaaS comparisons, pricing leak audits, and open-source architecture teardowns.</description>
    <language>en-us</language>
    <lastBuildDate>${buildDate}</lastBuildDate>
    <atom:link href="${baseUrl}/rss.xml" rel="self" type="application/rss+xml" />
${topItems
  .map(
    (item) => `    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${escapeXml(item.url)}</link>
      <guid isPermaLink="true">${escapeXml(item.url)}</guid>
      <pubDate>${Number.isNaN(item.date.getTime()) ? buildDate : item.date.toUTCString()}</pubDate>
      <category>${escapeXml(item.category)}</category>
      <description>${escapeXml(item.description)}</description>
      <enclosure url="${escapeXml(item.imageUrl)}" type="image/png" length="0" />
    </item>`
  )
  .join('\n')}
  </channel>
</rss>`;

  return new Response(rssXml, {
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=1800',
    },
  });
}
