// Google Scholar research workbench. Injected by scripts/build-client.mjs after W exists.
const ScholarPanel = (() => {
  const h = React.createElement;
  const { useCallback, useEffect, useMemo, useRef, useState } = React;
  const ROUTE = 'api/dsh-email/scholar';
  const PAGE_ID = 'dsh-email.scholar';
  const STATUS_LABELS = { pending: '待分析', running: '分析中', retry: '待重试', done: '已完成', failed: '失败' };
  const listText = value => Array.isArray(value) ? value : [];
  function followedAuthorsText(value) {
    return listText(value?.authors).map(author => author.name + (listText(author.aliases).length ? ' | ' + author.aliases.join(', ') : '')).join('\n');
  }
  function parseFollowedAuthorsText(value) {
    const authors = [];
    for (const raw of String(value || '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const separator = line.indexOf('|');
      const name = (separator < 0 ? line : line.slice(0, separator)).trim();
      const aliases = separator < 0 ? [] : line.slice(separator + 1).split(/[，,;；]/).map(item => item.trim()).filter(Boolean);
      if (!name) throw new Error('作者行缺少规范姓名：' + line);
      authors.push({ name, aliases });
    }
    if (!authors.length) throw new Error('请至少保留一位关注作者。');
    return authors;
  }
  function apiError(body, status) {
    const error = new Error(body?.error?.message || `请求失败 (${status})`);
    error.status = status;
    return error;
  }
  async function jsonBody(response) {
    try { return await response.json(); }
    catch { return { ok: false, error: { message: `服务返回了不可识别的响应 (${response.status})` } }; }
  }
  async function call(action, payload = {}, signal) {
    const response = await fetch(ROUTE, { credentials: 'same-origin', method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', 'x-dsh-email-scholar': '1' },
      body: JSON.stringify({ action, ...payload }) });
    const body = await jsonBody(response);
    if (!response.ok || !body.ok) throw apiError(body, response.status);
    return body.value;
  }
  async function query(params, signal) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== '' && value !== false && value !== undefined) search.set(key, String(value));
    const response = await fetch(ROUTE + (search.size ? '?' + search : ''), { credentials: 'same-origin', signal, headers: { 'x-dsh-email-scholar': '1' } });
    const body = await jsonBody(response);
    if (!response.ok || !body.ok) throw apiError(body, response.status);
    return body.value;
  }
  function Button({ children, primary, active, quiet, dismiss, compact, ...props }) {
    return h('button', { type: 'button', ...props, 'aria-pressed': props['aria-pressed'] ?? (active === undefined ? undefined : !!active), className: ['dsh-scholar__button', primary && 'dsh-scholar__button--primary', active && 'dsh-scholar__button--active', quiet && 'dsh-scholar__button--quiet', dismiss && 'dsh-scholar__button--dismiss', compact && 'dsh-scholar__button--compact'].filter(Boolean).join(' ') }, children);
  }
  function Section({ title, children }) {
    return h('section', { className: 'dsh-scholar__section' }, h('h3', null, title), children);
  }
  function TextOrList({ value, ordered = false }) {
    const items = Array.isArray(value);
    if (items && value.length) return h('ul', null, value.map((item, index) => h('li', { key: index }, item)));
    return h('p', null, items ? '模型没有返回更多条目。' : (value || '尚无分析结果。'));
  }
  function SourceLink({ href, children }) {
    if (!/^https?:\/\//i.test(String(href || ''))) return null;
    return h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, children || href);
  }
  function publicationTypeLabel(paper) {
    return paper?.publicationType === 'review' ? 'Review' : paper?.publicationType === 'research' ? 'Research' : '类型待核对';
  }
  function publicationDateLabel(value) {
    const date = String(value || '').trim();
    if (!date) return '未获取';
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
    if (/^\d{4}-\d{2}$/.test(date)) return date + '（仅到月份）';
    if (/^\d{4}$/.test(date)) return date + '（仅到年份）';
    return date;
  }
  function correspondingAuthorsLabel(paper) {
    const names = listText(paper?.correspondingAuthors).filter(Boolean);
    return names.length ? names.join('、') : '来源未标注';
  }
  function firstAuthorOf(paper) {
    const name = Array.isArray(paper.authors) && paper.authors.length ? String(paper.authors[0]).trim() : '';
    return name || '未获取作者';
  }
  function dateParts(value) {
    const match = /^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?/.exec(String(value || ''));
    return match ? match.slice(1).map(part => Number(part || 0)) : [0, 0, 0];
  }
  function authorGroups(papers) {
    const groups = new Map();
    for (const paper of papers) {
      const author = firstAuthorOf(paper);
      if (!groups.has(author)) groups.set(author, []);
      groups.get(author).push(paper);
    }
    return [...groups].map(([author, papers]) => ({ author, papers }))
      .sort((left, right) => (left.author === '未获取作者') - (right.author === '未获取作者') || left.author.normalize('NFKC').localeCompare(right.author.normalize('NFKC'), 'en'))
      .map(group => ({
        ...group,
        papers: group.papers.slice().sort((left, right) => {
          const a = dateParts(left.publishedAt), b = dateParts(right.publishedAt);
          return b[0] - a[0] || b[1] - a[1] || b[2] - a[2] || left.title.localeCompare(right.title, 'en');
        }),
      }));
  }
  function citationMapModel(papers, collapsed = {}, dismissedPapers = []) {
    const titleKey = value => String(value || '').normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const dismissedKeys = new Set(dismissedPapers.map(paper => titleKey(paper.title)).filter(Boolean));
    const isDismissedTitle = value => {
      const key = titleKey(value);
      if (dismissedKeys.has(key)) return true;
      const stem = key.replace(/(?:\s*(?:…|\.{3}))$/, '');
      return stem.length >= 20 && [...dismissedKeys].some(other => other.startsWith(stem) || stem.startsWith(other));
    };
    const paperActivity = paper => {
      const value = String(paper?.updatedAt || paper?.publishedAt || paper?.createdAt || '');
      const time = Date.parse(value);
      return Number.isFinite(time) ? time : 0;
    };
    const roots = new Map();
    const ensure = author => {
      if (!roots.has(author)) roots.set(author, { author, authored: [], citing: [] });
      return roots.get(author);
    };
    for (const paper of papers) {
      if (paper.type === 'authored') {
        const author = String(paper.matched_author || paper.target_author || '').trim();
        if (author) ensure(author).authored.push(paper);
      } else if (paper.type === 'citing') {
        const author = String(paper.target_author || '').trim();
        if (author && String(paper.cited_paper_title || '').trim()) ensure(author).citing.push(paper);
      }
    }
    const groups = [...roots.values()].sort((a, b) => a.author.localeCompare(b.author, 'zh-CN')).map(root => {
      const mids = root.authored.slice().sort((a, b) => String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')))
        .map(paper => ({ kind: 'authored', paper, leaves: [], key: 'mid:' + root.author + ':' + titleKey(paper.title) }));
      const byTitle = new Map(mids.map(mid => [titleKey(mid.paper.title), mid]));
      for (const paper of root.citing.slice().sort((a, b) => String(a.cited_paper_title || '').localeCompare(String(b.cited_paper_title || ''), 'zh-CN'))) {
        if (isDismissedTitle(paper.cited_paper_title)) continue;
        const cited = String(paper.cited_paper_title || '').trim();
        const key = titleKey(cited);
        let mid = byTitle.get(key);
        if (!mid) {
          const stem = key.replace(/(?:\s*(?:…|\.{3}))$/, '');
          const matches = stem.length >= 20 ? mids.filter(item => item.paper && titleKey(item.paper.title).startsWith(stem)) : [];
          if (matches.length === 1) mid = matches[0];
        }
        if (!mid) {
          mid = { kind: 'stub', title: cited, leaves: [], key: 'mid:' + root.author + ':' + key };
          mids.push(mid);
          byTitle.set(key, mid);
        }
        if (!mid.leaves.some(leaf => leaf.id === paper.id)) mid.leaves.push(paper);
      }
      const authoredCount = mids.filter(mid => mid.kind === 'authored').length;
      const citingCount = mids.reduce((sum, mid) => sum + mid.leaves.length, 0);
      return {
        key: 'root:' + root.author, author: root.author, activity: Math.max(0, ...root.authored.map(paperActivity), ...root.citing.map(paperActivity)),
        dynamics: authoredCount + citingCount, authoredCount, citingCount,
        initials: root.author.split(/\s+/).filter(Boolean).map((word, index, words) => index === 0 || index === words.length - 1 ? word[0] : '').join('').toUpperCase(), mids,
      };
    }).filter(group => group.mids.length > 0);
    const rootX = 4, rootW = 220, rootH = 82;
    const midX = 244, midW = 250, midH = 122;
    const leafX = 522, leafW = 320, leafH = 98;
    const leafGap = 10, blockGap = 18, groupGap = 38;
    let cursor = 18;
    const placed = { roots: [], mids: [], leaves: [] }, paths = [];
    const bendPath = (sx, sy, ex, ey) => {
      const bend = Math.max(36, (ex - sx) * .46);
      return 'M ' + sx + ' ' + sy + ' C ' + (sx + bend) + ' ' + sy + ', ' + (ex - bend) + ' ' + ey + ', ' + ex + ' ' + ey;
    };
    for (const group of groups) {
      const groupTop = cursor;
      const rootCollapsed = collapsed[group.key] === true;
      const visibleMids = rootCollapsed ? [] : group.mids;
      for (const mid of visibleMids) {
        const midCollapsed = collapsed[mid.key] === true;
        const visibleLeaves = midCollapsed ? [] : mid.leaves;
        const leafBlock = visibleLeaves.length * leafH + Math.max(0, visibleLeaves.length - 1) * leafGap;
        const blockHeight = Math.max(midH, leafBlock);
        const midTop = cursor + (blockHeight - midH) / 2;
        const leafTop = cursor + (blockHeight - leafBlock) / 2;
        placed.mids.push({ ...mid, collapsed: midCollapsed, author: group.author, x: midX, y: midTop, width: midW, height: midH });
        for (const [index, paper] of visibleLeaves.entries()) {
          const y = leafTop + index * (leafH + leafGap);
          placed.leaves.push({ paper, author: group.author, x: leafX, y, width: leafW, height: leafH });
          paths.push(bendPath(midX + midW, midTop + midH / 2, leafX, y + leafH / 2));
        }
        cursor += blockHeight + blockGap;
      }
      if (visibleMids.length) cursor -= blockGap;
      const groupBottom = rootCollapsed ? groupTop + rootH : cursor;
      const rootY = rootCollapsed ? groupTop : (groupTop + groupBottom) / 2 - rootH / 2;
      placed.roots.push({ ...group, collapsed: rootCollapsed, hiddenCount: group.mids.length, x: rootX, y: rootY, width: rootW, height: rootH });
      for (const mid of placed.mids.filter(item => item.author === group.author)) {
        paths.push(bendPath(rootX + rootW, rootY + rootH / 2, midX, mid.y + midH / 2));
      }
      cursor = groupBottom + groupGap;
    }
    return { groups, placed, paths, width: leafX + leafW + 20, height: Math.max(180, cursor - groupGap + 24) };
  }
  function defaultCitationCollapse(model) {
    const collapsed = {};
    // Reference behavior: with >2 authors only the two with newest activity stay open.
    const recent = model.groups.slice().sort((a, b) => b.activity - a.activity || a.author.normalize('NFKC').localeCompare(b.author.normalize('NFKC'), 'en')).slice(0, 2);
    const keep = new Set(recent.map(group => group.key));
    if (model.groups.length > 2) for (const group of model.groups) collapsed[group.key] = !keep.has(group.key);
    // A long citation branch starts collapsed as well (>5 leaves).
    for (const group of model.groups) for (const mid of group.mids) if (mid.leaves.length > 5) collapsed[mid.key] = true;
    return collapsed;
  }
  function CitationMap({ papers, onOpen, onOpenOriginal, dismissedPapers = [] }) {
    const baseModel = useMemo(() => citationMapModel(papers, {}, dismissedPapers), [papers, dismissedPapers]);
    const signature = baseModel.groups.map(group => group.key + ':' + group.mids.length + ':' + group.dynamics).join('|');
    const [collapse, setCollapse] = useState(null);
    // Reset only when the actual graph changed; background refreshes preserve the user's toggles.
    useEffect(() => { setCollapse(null); }, [signature]);
    const collapsed = collapse ?? defaultCitationCollapse(baseModel);
    const model = useMemo(() => citationMapModel(papers, collapsed, dismissedPapers), [papers, collapsed, dismissedPapers]);
    const authored = papers.filter(paper => paper.type === 'authored').length;
    const citing = model.groups.reduce((total, group) => total + group.mids.reduce((sum, mid) => sum + mid.leaves.length, 0), 0);
    const compact = (value, limit) => { const text = String(value || '').replace(/\s+/g, ' ').trim(); return text.length <= limit ? text : text.slice(0, limit - 1).trim() + '…'; };
    const yearOf = paper => { const match = /^(\d{4})/.exec(String(paper?.publishedAt || '')); return match ? match[1] : '年份待核对'; };
    const tagOf = paper => { const tag = listText(paper.analysis?.tags).find(Boolean); return tag ? compact(tag, 8) : '引用研究'; };
    const isNew = paper => { const activity = Date.parse(String(paper?.updatedAt || paper?.createdAt || '')); return Number.isFinite(activity) && Date.now() - activity <= 86400000; };
    const open = paper => { if (paper && onOpen) onOpen(paper.id); };
    const nodeStyle = item => ({ left: item.x + 'px', top: item.y + 'px', width: item.width + 'px', height: item.height + 'px' });
    const toggleStyle = item => ({ left: (item.x + item.width - 13) + 'px', top: (item.y + item.height / 2 - 13) + 'px' });
    const toggle = (event, key) => { event.preventDefault(); event.stopPropagation(); setCollapse({ ...collapsed, [key]: !collapsed[key] }); };
    const setAll = value => {
      const next = {};
      for (const group of baseModel.groups) {
        next[group.key] = value;
        for (const mid of group.mids) if (mid.leaves.length) next[mid.key] = value;
      }
      setCollapse(next);
    };
    const allKeys = baseModel.groups.flatMap(group => [group.key, ...group.mids.filter(mid => mid.leaves.length).map(mid => mid.key)]);
    const renderToggle = item => h('button', {
      key: 'toggle-' + item.key, type: 'button',
      className: 'dsh-scholar__map-toggle' + (item.collapsed ? ' dsh-scholar__map-toggle--collapsed' : ''),
      style: toggleStyle(item), onClick: event => toggle(event, item.key),
      'aria-expanded': !item.collapsed, 'aria-label': item.collapsed ? '展开 ' + item.author + ' 的分支' : '折叠 ' + item.author + ' 的分支',
      title: item.collapsed ? '展开该分支' : '折叠该分支',
    }, item.collapsed ? '+' + (item.hiddenCount ?? item.leaves?.length ?? 0) : '−');
    return h('section', { className: 'dsh-scholar__mindmap', 'aria-labelledby': 'scholar-map-heading' },
      h('div', { className: 'dsh-scholar__mindmap-head' },
        h('div', null,
          h('h2', { id: 'scholar-map-heading' }, '文献引用思维导图'),
          h('p', null, '关注作者 → 原文献 → 引用文献。圆形 −/+N 折叠分支；点击文献卡片跳到下方详细卡片。')),
        h('div', { className: 'dsh-scholar__map-actions' },
          h('button', { type: 'button', className: 'dsh-scholar__map-pill', onClick: () => setAll(false), disabled: !model.groups.length }, '全部展开'),
          h('button', { type: 'button', className: 'dsh-scholar__map-pill', onClick: () => setAll(true), disabled: !model.groups.length }, '全部折叠')),
        h('div', { className: 'dsh-scholar__map-legend' },
          h('span', null, h('i', { className: 'dsh-scholar__map-dot dsh-scholar__map-dot--blue' }), '被引用原文献'),
          h('span', null, h('i', { className: 'dsh-scholar__map-dot dsh-scholar__map-dot--teal' }), '新发表'),
          h('span', null, h('i', { className: 'dsh-scholar__map-dot dsh-scholar__map-dot--gray' }), '引用文献'))),
      h('div', { className: 'dsh-scholar__map-stats' },
        [['关注作者', model.groups.length], ['新发表', authored], ['被引用原文献', originalsCount(model)], ['引用文献', citing]].map(([label, value]) =>
          h('div', { className: 'dsh-scholar__map-stat', key: label }, h('strong', null, value), h('span', null, label)))),
      model.groups.length ? h('div', { className: 'dsh-scholar__map-scroll' },
        h('div', { className: 'dsh-scholar__map-canvas', style: { width: model.width + 'px', height: model.height + 'px' } },
          h('svg', { className: 'dsh-scholar__map-links', width: model.width, height: model.height, viewBox: '0 0 ' + model.width + ' ' + model.height, 'aria-hidden': 'true' },
            model.paths.map((path, index) => h('path', { key: index, d: path }))),
          model.placed.roots.map(root => h(React.Fragment, { key: root.key },
            h('div', { className: 'dsh-scholar__map-node dsh-scholar__map-node--root', style: nodeStyle(root) },
              h('span', { className: 'dsh-scholar__map-avatar' }, root.initials),
              h('span', { className: 'dsh-scholar__map-root-copy' }, h('small', null, '关注作者'), h('strong', null, root.author),
                h('em', null, root.citingCount + ' 篇引用 · ' + root.authoredCount + ' 篇新发表'))),
            renderToggle(root),
            root.collapsed ? h('span', { className: 'dsh-scholar__map-collapsed-label', style: { left: (root.x + root.width + 38) + 'px', top: (root.y + root.height / 2 - 12) + 'px' } }, '已折叠 · ' + root.dynamics + ' 篇动态') : null)),
          model.placed.mids.map(mid => {
            const body = [h('span', { key: 'icon', className: 'dsh-scholar__map-icon' }, mid.kind === 'authored' ? '✦' : '▤'),
              h('span', { key: 'copy', className: 'dsh-scholar__map-copy' },
                h('span', { className: 'dsh-scholar__map-badge ' + (mid.kind === 'authored' ? 'dsh-scholar__map-badge--teal' : 'dsh-scholar__map-badge--blue') }, mid.kind === 'authored' ? '关注作者新文章' : '被引用原文献'),
                mid.paper && isNew(mid.paper) ? h('span', { className: 'dsh-scholar__map-new' }, 'NEW') : null,
                mid.paper ? h('span', { className: 'dsh-scholar__map-publication dsh-scholar__map-publication--' + (mid.paper.publicationType === 'review' ? 'review' : mid.paper.publicationType === 'research' ? 'research' : 'unknown') }, publicationTypeLabel(mid.paper)) : null,
                h('strong', { title: mid.paper?.title || mid.title }, compact(mid.paper?.title || mid.title, 58)),
                h('small', null, mid.kind === 'authored' ? publicationDateLabel(mid.paper.publishedAt) + ' · ' + (mid.paper.journal || '期刊待核对') + ' · ' + mid.leaves.length + ' 篇引用' : '年份待核对 · 期刊待核对 · ' + mid.leaves.length + ' 篇引用'),
                mid.collapsed ? h('small', { className: 'dsh-scholar__map-collapsed-note' }, '已折叠 ' + mid.leaves.length + ' 篇引用') : null,
                h('small', { className: 'dsh-scholar__map-corresponding', title: '通讯作者：' + (mid.paper ? correspondingAuthorsLabel(mid.paper) : '来源未标注') }, '通讯作者：' + (mid.paper ? correspondingAuthorsLabel(mid.paper) : '来源未标注')))];
            return h(React.Fragment, { key: mid.key },
              h('button', {
                type: 'button', className: 'dsh-scholar__map-node ' + (mid.kind === 'authored' ? 'dsh-scholar__map-node--authored' : 'dsh-scholar__map-node--cited'),
                style: nodeStyle(mid), onClick: () => onOpenOriginal(mid),
                title: '查看原文献总结：' + (mid.paper?.title || mid.title),
                'aria-label': '查看原文献总结：' + (mid.paper?.title || mid.title),
              }, body),
              mid.leaves.length ? renderToggle(mid) : null);
          }),
          model.placed.leaves.map(leaf => h('button', { key: 'leaf-' + leaf.paper.id + '-' + leaf.author, type: 'button', className: 'dsh-scholar__map-node dsh-scholar__map-node--leaf', style: nodeStyle(leaf), onClick: () => open(leaf.paper), title: leaf.paper.title },
            h('span', { className: 'dsh-scholar__map-leaf-icon' }, '▤'),
            h('span', { className: 'dsh-scholar__map-leaf-copy' }, h('strong', null, compact(leaf.paper.title, 48)),
              h('small', null, yearOf(leaf.paper) + ' · ' + compact(leaf.paper.journal || '期刊待核对', 20), h('span', { className: 'dsh-scholar__map-tag' }, tagOf(leaf.paper)), isNew(leaf.paper) ? h('span', { className: 'dsh-scholar__map-new' }, 'NEW') : null),
              h('small', { className: 'dsh-scholar__map-corresponding', title: '通讯作者：' + correspondingAuthorsLabel(leaf.paper) },
                h('span', { className: 'dsh-scholar__map-publication dsh-scholar__map-publication--' + (leaf.paper.publicationType === 'review' ? 'review' : leaf.paper.publicationType === 'research' ? 'research' : 'unknown') }, publicationTypeLabel(leaf.paper)),
                ' 通讯：' + correspondingAuthorsLabel(leaf.paper))))) ))
        : h('div', { className: 'dsh-scholar__map-empty' }, h('strong', null, '暂无可绘制的文献'), h('span', null, itemsUnreadText(papers))));
  }
  function originalsCount(model) {
    return model.groups.reduce((sum, group) => sum + group.mids.length, 0);
  }
  function itemsUnreadText(papers) {
    return papers.length ? '只有通过白名单和引用关系校验的未读文献才会出现在这里。' : '当前文献都已读；新邮件入库后会自动显示。';
  }
  function localizedError(value) {
    return String(value)
      .replaceAll('No candidate passed exact DOI/title verification', '没有候选通过 DOI 与题名严格核验，未用相似题名替代')
      .replaceAll('Multiple candidates passed title verification; refusing to guess', '多个候选通过题名核验；为避免错配，没有猜测选择')
      .replaceAll('PubMed returned no candidate identifiers', 'PubMed 未返回匹配的候选编号')
      .replaceAll('PubMed title verification was missing or ambiguous', 'PubMed 的题名核验缺失或存在歧义')
      .replaceAll('The operation was aborted due to timeout', '请求超时，未补齐该来源')
      .replaceAll('This operation was aborted', '请求被中止，未补齐该来源')
      .replaceAll('Europe PMC full text unavailable', 'Europe PMC 合法开放全文未能补齐')
      .replaceAll('ChemRxiv public API HTTP 403', 'ChemRxiv 公共接口被 Cloudflare 拦截（403），未绕过')
      .replaceAll('Unpaywall', 'Unpaywall');
  }

  const EVIDENCE_LABELS = { fulltext: '全文分析', abstract: '仅摘要分析', snippet: '仅邮件片段', metadata: '仅标题推测' };
  function evidenceLabel(paper) {
    const scope = paper?.evidenceScope;
    if (scope === 'fulltext') {
      const source = paper?.fullTextSource?.label || '已获取全文';
      return '全文分析 · ' + source;
    }
    return EVIDENCE_LABELS[scope] || '仅标题推测';
  }
  function evidenceExplanation(paper) {
    if (paper.evidenceScope === 'fulltext') {
      const source = paper.fullTextSource || {};
      return '已获取真实全文并只基于该正文分析' + (source.label ? '（来源：' + source.label + '）' : '') +
        (source.truncated ? '；正文过长，已按「摘要 → 结果 → 方法 → 讨论」优先顺序截断。' : '。');
    }
    const attempts = listText(paper.fullTextAttempts).filter(row => row && !row.ok);
    const tried = attempts.length ? '已尝试：' + attempts.map(row => row.source).join(' → ') + '。' : '';
    if (paper.evidenceScope === 'abstract') return '只获取到公开摘要，未阅读全文，因此不输出正文级实验细节与数据判据。' + tried;
    if (paper.evidenceScope === 'snippet') return '只获取到 Google Scholar 邮件片段，既不是摘要也不是全文；分析已按片段证据约束。' + tried;
    return '只核验到标题与公开题录，未获取摘要或全文；未用题目猜测正文结论。' + tried;
  }
  function uploadPdfToHost(paperId, file) {
    const route = ROUTE + '/upload';
    return fetch(route, {
      method: 'POST', credentials: 'same-origin',
      headers: {
        'x-dsh-email-scholar': '1', 'x-dsh-scholar-paper': paperId,
        'x-dsh-scholar-filename': encodeURIComponent(file.name || 'uploaded.pdf'),
        'content-type': 'application/pdf',
      },
      body: file,
    }).then(async response => {
      const body = await jsonBody(response);
      if (!response.ok || !body.ok) throw apiError(body, response.status);
      return body.value;
    });
  }
  function OriginalDialog({ original, onClose }) {
    const [result, setResult] = useState(null);
    const [lookupError, setLookupError] = useState('');
    const [loading, setLoading] = useState(true);
    const mid = original;
    const paper = mid.paper;
    const title = paper?.title || mid.title;
    useEffect(() => {
      const controller = new AbortController();
      let mounted = true;
      setResult(null);
      setLookupError('');
      setLoading(true);
      void call('lookupOriginal', { id: paper?.id || '', title, target_author: mid.author }, controller.signal)
        .then(value => { if (mounted) setResult(value); })
        .catch(error => { if (mounted && error.name !== 'AbortError') setLookupError(error.message); })
        .finally(() => { if (mounted) setLoading(false); });
      return () => { mounted = false; controller.abort(); };
    }, [mid.key, paper?.id, title]);
    const current = result || {};
    const authors = listText(current.authors || paper?.authors).filter(Boolean);
    const summary = current.profileAbstract || current.abstract || paper?.analysis?.oneSentence || '';
    const summaryEvidence = current.webMode === 'dsh-web-searched'
      ? '插件已通过 DSH 网页服务搜索公开来源，并根据检索到的内容生成简明总结；不代表已阅读全文。'
      : current.abstract ? '以下为公开数据库中实际返回的摘要，不代表已阅读全文。'
        : (current.profileAbstract || paper?.analysis?.oneSentence) ? '以下为插件基于已有证据生成的简要分析，不等于原文摘要。'
          : '公开网页检索没有找到足够内容。保留实际作者、期刊和日期，未补写不存在的摘要。';
    const titleForSearch = current.title || title;
    const scholarSearchUrl = 'https://scholar.google.com/scholar?q=' + encodeURIComponent(String(titleForSearch).replace(/[\s\u2026.]+$/, ''));
    const paperUrl = /^https?:\/\//i.test(String(current.url || '')) ? current.url : (paper && /^https?:\/\//i.test(String(paper.url || '')) ? paper.url : '');
    const facts = [
      ['原文网址', paperUrl ? h(SourceLink, { href: paperUrl }, paperUrl) : h(SourceLink, { href: scholarSearchUrl }, '在 Google Scholar 搜索：' + String(titleForSearch).slice(0, 60))],
      ['作者', authors.length ? authors.join('、') : '未获取作者'],
      ['杂志', current.journal || paper?.journal || '未获取杂志'],
      ['发表时间', publicationDateLabel(current.publishedAt || paper?.publishedAt)],
    ];
    return h('div', { className: 'dsh-scholar__dialog-backdrop', onClick: event => { if (event.target === event.currentTarget) onClose(); } },
      h('section', { className: 'dsh-scholar__dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'original-summary-title' },
        h('header', { className: 'dsh-scholar__dialog-head' },
          h('div', null, h('p', { className: 'dsh-scholar__dialog-eyebrow' }, '原文献 · 自动检索'),
            h('h2', { id: 'original-summary-title' }, result?.title || title)),
          h('button', { type: 'button', className: 'dsh-scholar__dialog-close', onClick: onClose, 'aria-label': '关闭原文献摘要' }, '×')),
        h('div', { className: 'dsh-scholar__dialog-body' },
          h('div', { className: 'dsh-scholar__lookup-status', role: 'status' },
            loading ? h('span', { className: 'dsh-scholar__lookup-loading' }, '正在搜索公开网页并总结这篇文献的摘要…')
              : h('span', null, current.doi ? '已检索 · DOI ' + current.doi : (current.found ? '公开元数据检索完成' : '检索完成'))),
          h('section', { className: 'dsh-scholar__original-simple-summary' },
            h('h3', null, '简单摘要'),
            loading && !summary ? h('p', { className: 'dsh-scholar__dialog-muted' }, '正在检索，请稍候。') : h('p', null, summary || '暂未检索到公开摘要。'),
            h('p', { className: 'dsh-scholar__evidence-note' }, summaryEvidence)),
          h('dl', { className: 'dsh-scholar__original-facts' }, facts.map(([label, value]) => h('div', { key: label, className: 'dsh-scholar__original-fact' },
            h('dt', null, label), h('dd', null, value)))),
          lookupError ? h('p', { className: 'dsh-scholar__lookup-error', role: 'alert' }, '公开元数据检索未完成：' + lookupError + '。已保留当前文献信息，未生成替代摘要。关闭后可再次点开重试。') : null)));
  }
  function FavoritesView({ papers, expanded, onExpand, onAction, onUpload }) {
    const groups = authorGroups(papers);
    return h('section', { className: 'dsh-scholar__favorites', 'aria-labelledby': 'favorite-heading' },
      h('div', { className: 'dsh-scholar__details-title' }, h('div', null,
        h('h2', { id: 'favorite-heading' }, '★ 我的收藏文献'),
        h('p', null, '这里汇总你点击 ☆ 收藏的论文，可继续展开总结、标为已读或取消收藏。')),
        h('span', { className: 'dsh-scholar__favorite-count' }, papers.length + ' 篇收藏 · ' + papers.filter(paper => !paper.readAt).length + ' 篇未读')),
      groups.length ? h('div', { className: 'dsh-scholar__list' }, groups.map(group => h('section', { className: 'dsh-scholar__group', key: group.author },
        h('h2', { className: 'dsh-scholar__group-heading' }, group.author + '（' + group.papers.length + ' 篇）'),
        group.papers.map(paper => h(PaperCard, { key: paper.id, paper, expanded: expanded === paper.id,
          onExpand: () => { const next = expanded === paper.id ? null : paper.id; onExpand(next); if (next && !paper.readAt) void onAction('setRead', { id: paper.id, read: true }); }, onAction, onUpload }))))) : h('div', { className: 'dsh-scholar__empty' },
        h('strong', null, '还没有收藏文献'), h('span', null, '在文献卡片上点击 ☆ 收藏，论文会立即出现在这里。')));
  }
  function TrashView({ papers, onAction }) {
    const [search, setSearch] = useState('');
    const filtered = useMemo(() => {
      const needle = search.trim().toLocaleLowerCase();
      if (!needle) return papers;
      return papers.filter(paper => [paper.title, listText(paper.authors).join(' '), paper.journal, paper.note]
        .filter(Boolean).join(' ').toLocaleLowerCase().includes(needle));
    }, [papers, search]);
    const clear = () => {
      if (!papers.length || !window.confirm(`确定清空回收站吗？${papers.length} 篇文献将被彻底删除，后续同步不会重新拉回。`)) return;
      void onAction('emptyTrash', {});
    };
    const remove = paper => {
      if (!window.confirm(`确定彻底删除《${paper.title}》吗？此操作不可恢复，后续同步不会重新拉回。`)) return;
      void onAction('deleteForever', { id: paper.id });
    };
    const compact = (value, max = 240) => {
      const text = String(value || '').replace(/\s+/g, ' ').trim();
      return text.length > max ? text.slice(0, max - 1).trim() + '…' : text;
    };
    const movedAt = value => {
      const time = Date.parse(String(value || ''));
      return Number.isFinite(time) ? new Date(time).toLocaleString('zh-CN', { hour12: false }) : '时间待核对';
    };
    return h('section', { className: 'dsh-scholar__trash', 'aria-labelledby': 'trash-heading' },
      h('div', { className: 'dsh-scholar__trash-toolbar' },
        h('div', null,
          h('h2', { id: 'trash-heading' }, '回收站'),
          h('p', null, '不感兴趣的文献不会在主列表与思维导图中展示，也不会被自动刷新重新拉回。')),
        h('div', { className: 'dsh-scholar__trash-actions', role: 'search' },
          h('input', { value: search, onChange: event => setSearch(event.target.value), placeholder: '搜索标题、作者、期刊、备注', 'aria-label': '搜索回收站' }),
          h(Button, { quiet: true, disabled: !papers.length, onClick: clear }, '清空回收站'))),
      papers.length === 0 ? h('div', { className: 'dsh-scholar__empty' }, h('strong', null, '回收站为空'), h('span', null, '点击文献卡片的“不感兴趣”，文献会暂存到这里。'))
        : filtered.length === 0 ? h('div', { className: 'dsh-scholar__empty' }, '没有符合搜索条件的回收站文献。')
          : h('div', { className: 'dsh-scholar__trash-list' }, filtered.map(paper => h('article', { className: 'dsh-scholar__trash-card', key: paper.id, 'data-paper-id': paper.id },
            h('div', { className: 'dsh-scholar__trash-card-head' },
              h('div', null,
                h('h3', null, paper.title),
                h('p', { className: 'dsh-scholar__subtitle' }, listText(paper.authors).join('、') || '作者待核对'))),
            h('div', { className: 'dsh-scholar__trash-facts' },
              h('span', null, paper.journal || '期刊待核对'),
              h('span', null, '发表：' + publicationDateLabel(paper.publishedAt)),
              h('span', null, '移入：' + movedAt(paper.dismissedAt))),
            h('p', { className: 'dsh-scholar__trash-abstract' }, compact(paper.analysis?.oneSentence || paper.abstract || '暂无摘要')),
            paper.note ? h('div', { className: 'dsh-scholar__note dsh-scholar__note--static' }, h('strong', null, '备注'), h('span', null, paper.note)) : null,
            h('div', { className: 'dsh-scholar__actions' },
              h(Button, { quiet: true, onClick: () => onAction('restore', { id: paper.id }) }, '恢复'),
              h(Button, { quiet: true, dismiss: true, onClick: () => remove(paper) }, '彻底删除'))))));
  }

  function PaperCard({ paper, expanded, onExpand, onAction, onUpload }) {
    const analysis = paper.analysis || {};
    const [correspondingDraft, setCorrespondingDraft] = useState(() => listText(paper.correspondingAuthors).join('、'));
    const [editingNote, setEditingNote] = useState(false);
    const [noteDraft, setNoteDraft] = useState(paper.note || '');
    const [dragging, setDragging] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [uploadError, setUploadError] = useState('');
    const fileInput = useRef(null);
    const pickPdf = () => fileInput.current?.click();
    const submitPdf = async file => {
      if (!file) return;
      if (!/\.pdf$/i.test(file.name || '') && file.type !== 'application/pdf') { setUploadError('只接受 .pdf 文件'); return; }
      if (file.size > 25 * 1024 * 1024) { setUploadError('PDF 超过 25 MiB 上限'); return; }
      if (typeof onUpload !== 'function') { setUploadError('当前界面未接入上传通道'); return; }
      setUploading(true); setUploadError('');
      try { await onUpload(paper.id, file); }
      catch (error) { setUploadError(error?.message || String(error)); }
      finally { setUploading(false); }
    };
    const dragOver = event => {
      if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return;
      event.preventDefault(); setDragging(true);
    };
    const dropPdf = event => {
      event.preventDefault(); setDragging(false);
      const file = event.dataTransfer?.files?.[0];
      if (file) void submitPdf(file);
    };
    const status = STATUS_LABELS[paper.analysisStatus] || paper.analysisStatus;
    const publicationType = publicationTypeLabel(paper);
    const corresponding = correspondingAuthorsLabel(paper);
    const failed = paper.analysisStatus === 'failed' || paper.analysisStatus === 'retry';
    const typeLabel = paper.type === 'authored' ? '关注作者新文章' : paper.type === 'citing' ? '引用关注作者' : paper.discoveredFrom === 'manual' ? '手动导入' : '未验证历史条目';
    const awaiting = ['pending', 'running', 'retry'].includes(paper.analysisStatus);
    useEffect(() => { setCorrespondingDraft(listText(paper.correspondingAuthors).join('、')); }, [paper.correspondingAuthors, paper.id]);
    useEffect(() => { setNoteDraft(paper.note || ''); }, [paper.note, paper.id]);
    const beginNote = () => { setNoteDraft(paper.note || ''); setEditingNote(true); };
    const saveNote = async () => { const saved = await onAction('saveNote', { id: paper.id, note: noteDraft }); if (saved) setEditingNote(false); };
    const noteKeys = event => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void saveNote(); }
      if (event.key === 'Escape') { event.preventDefault(); setNoteDraft(paper.note || ''); setEditingNote(false); }
    };
    const saveCorresponding = () => onAction('saveCorrespondingAuthors', {
      id: paper.id,
      authors: correspondingDraft.split(/[，,;；、\n]/).map(value => value.trim()).filter(Boolean),
    });
    const sections = [
      ['研究背景', analysis.background], ['科学问题', analysis.scientificQuestion],
      ['主要发现', analysis.findings], ['关键实验方法和证据', analysis.methodsAndEvidence],
      ['创新点', analysis.innovations], ['局限性', analysis.limitations],
      ['与我的研究方向的关系', analysis.relevance], ['可以借鉴的实验设计', analysis.experimentIdeas],
    ];
    return h('article', {
      id: 'paper-card-' + paper.id,
      className: 'dsh-scholar__card' + (paper.readAt ? ' dsh-scholar__card--read' : '') + (dragging ? ' dsh-scholar__card--dragging' : ''),
      'data-paper-id': paper.id,
      onDragOver: dragOver,
      onDragEnter: dragOver,
      onDragLeave: event => { if (event.currentTarget === event.target) setDragging(false); },
      onDrop: dropPdf,
    },
      h('input', { ref: fileInput, type: 'file', accept: 'application/pdf,.pdf', className: 'dsh-scholar__file-input', 'aria-hidden': 'true',
        onChange: event => { const file = event.target.files && event.target.files[0]; event.target.value = ''; if (file) void submitPdf(file); } }),
      h('div', { className: 'dsh-scholar__summary' },
        h('div', null,
          h('button', { className: 'dsh-scholar__title-button', onClick: onExpand, 'aria-expanded': expanded, 'aria-controls': 'paper-reader-' + paper.id },
            h('span', { className: 'dsh-scholar__title' }, paper.title),
            h('span', { className: 'dsh-scholar__subtitle' }, [firstAuthorOf(paper), paper.journal || '期刊待核对', paper.publishedAt || '发表日期待核对', evidenceLabel(paper)].join(' · ')))),
        Number.isFinite(analysis.relevanceScore) ? h('div', { className: 'dsh-scholar__score', title: '相关性评分', 'aria-label': `相关性评分 ${analysis.relevanceScore}/100` }, analysis.relevanceScore + ' / 100') : null,
        h('p', { className: 'dsh-scholar__summaryline' }, analysis.oneSentence || (paper.analysisStatus === 'pending' ? '论文已入库，等待分析。' : paper.lastError || '等待处理结果。')),
        paper.cited_paper_title ? h('p', { className: 'dsh-scholar__citation' }, `引用 ${paper.target_author || '关注作者'} 的论文：${paper.cited_paper_title}`) : null,
        editingNote ? h('div', { className: 'dsh-scholar__note-editor' },
          h('textarea', { value: noteDraft, onChange: event => setNoteDraft(event.target.value), onKeyDown: noteKeys, autoFocus: true, rows: 4, maxLength: 10000, 'aria-label': '编辑文献备注', placeholder: '写下需要你记住的内容…' }),
          h('div', { className: 'dsh-scholar__actions' },
            h(Button, { primary: true, onClick: saveNote }, '保存'),
            h(Button, { quiet: true, onClick: () => { setNoteDraft(paper.note || ''); setEditingNote(false); } }, '取消'),
            h('small', null, 'Ctrl/Cmd + Enter 保存 · Esc 取消')))
          : paper.note ? h('button', { type: 'button', className: 'dsh-scholar__note', onClick: beginNote, title: '点击编辑备注' },
            h('strong', null, '备注'), h('span', null, paper.note)) : null,
        h('div', { className: 'dsh-scholar__meta' },
          h('span', { className: 'dsh-scholar__tag dsh-scholar__tag--publication dsh-scholar__tag--' + (paper.publicationType === 'review' ? 'review' : paper.publicationType === 'research' ? 'research' : 'unknown') }, publicationType),
          h('span', { className: 'dsh-scholar__tag dsh-scholar__tag--alert' }, typeLabel),
          paper.matched_author ? h('span', { className: 'dsh-scholar__tag dsh-scholar__tag--alert' }, '命中：' + paper.matched_author) : null,
          h('span', { className: 'dsh-scholar__tag' + (failed ? ' dsh-scholar__tag--error' : ' dsh-scholar__tag--status') }, status),
          h('span', { className: 'dsh-scholar__read ' + (paper.readAt ? 'dsh-scholar__read--read' : 'dsh-scholar__read--unread'), title: paper.readAt ? '已读：不出现在首页未读思维导图' : '未读：保留在首页思维导图' }, paper.readAt ? '● 已读' : '● 未读提醒'),
          listText(analysis.tags).map(tag => h('span', { className: 'dsh-scholar__tag', key: tag }, tag))),
        h('div', { className: 'dsh-scholar__actions' },
          h(Button, { quiet: true, onClick: () => onAction('setFavorite', { id: paper.id, favorite: !paper.favorite }), 'aria-pressed': paper.favorite }, paper.favorite ? '★ 已收藏' : '☆ 收藏'),
          h(Button, { quiet: true, onClick: () => onAction('setRead', { id: paper.id, read: !paper.readAt }) }, paper.readAt ? '标为未读' : '标为已读'),
          h(Button, { quiet: true, disabled: awaiting, title: awaiting ? '当前分析已经在执行或排队中' : '重新分析会产生额外模型用量', onClick: () => onAction(failed ? 'retry' : 'reanalyze', { id: paper.id }) }, awaiting ? '已排队' : failed ? '重试分析' : '重新分析'),
          h(Button, { quiet: true, disabled: uploading, title: '本地解析 PDF 全文，不把文件上传到任何云端或 Supabase', onClick: pickPdf }, uploading ? '解析全文…' : '上传 PDF 全文分析'),
          h(Button, { quiet: true, onClick: () => onAction('exportMarkdown', { id: paper.id }) }, '导出 Markdown'),
          h(Button, { quiet: true, onClick: beginNote, 'aria-label': paper.note ? '编辑备注' : '添加备注' }, paper.note ? '编辑备注' : '备注'),
          h(Button, { quiet: true, onClick: onExpand }, expanded ? '收起' : '展开详情'),
          h(Button, { quiet: true, dismiss: true, compact: true, title: '不感兴趣', 'aria-label': '不感兴趣', onClick: () => onAction('dismiss', { id: paper.id }) },
            h('span', { className: 'dsh-scholar__dismiss-icon', 'aria-hidden': 'true' }),
            h('span', { className: 'dsh-scholar__dismiss-text' }, '不感兴趣')))),
      expanded ? h('div', { className: 'dsh-scholar__detail', id: 'paper-reader-' + paper.id, role: 'region', 'aria-label': '论文分析详情' },
        h(Section, { title: '文献基本信息' },
          h('div', { className: 'dsh-scholar__paper-facts' },
            h('p', null, h('strong', null, '发表时间：'), publicationDateLabel(paper.publishedAt)),
            h('p', null, h('strong', null, '全部作者：'), (paper.authors.length ? paper.authors.join('、') : '未获取作者')),
            h('div', { className: 'dsh-scholar__corresponding-edit' },
              h('strong', null, '通讯作者：'),
              h('input', { value: correspondingDraft, placeholder: '公开元数据未标注，可打开原文核对后补录', 'aria-label': '通讯作者，多个用顿号分隔', onChange: event => setCorrespondingDraft(event.target.value) }),
              h(Button, { quiet: true, onClick: saveCorresponding }, '保存通讯作者'),
              h('small', null, '多个作者用顿号或逗号分隔；保存后同步到导图和 HTML 报告。')))),
        sections.map(([title, value]) => h(Section, { key: title, title }, h(TextOrList, { value }))),
        h(Section, { title: '原文与证据来源' },
          h('p', null, h(SourceLink, { href: paper.url }, '原始论文链接')),
          paper.doi ? h('p', null, h(SourceLink, { href: 'https://doi.org/' + paper.doi.split('/').map(encodeURIComponent).join('/') }, 'DOI: ' + paper.doi)) : null,
          paper.sources.length ? h('ul', null, paper.sources.map((source, index) => h('li', { key: index }, h(SourceLink, { href: source.url }, source.provider), ' · ' + source.fields.join(', '), source.note ? ' · ' + source.note : ''))) : null,
          paper.analysisSessionId ? h('p', null, 'DSH 分析会话：', h('code', null, paper.analysisSessionId)) : null),
        h(Section, { title: '元数据与证据范围说明' },
          h('div', { className: 'dsh-scholar__evidence' },
            h('span', { className: 'dsh-scholar__evidence-tag dsh-scholar__evidence-tag--' + (paper.evidenceScope || 'metadata') }, EVIDENCE_LABELS[paper.evidenceScope] || '仅标题推测'),
            h('p', null, evidenceExplanation(paper)),
            paper.fullTextSource?.url ? h('p', null, '全文链接：', h(SourceLink, { href: paper.fullTextSource.url }, paper.fullTextSource.url)) : null,
            paper.fullTextSource?.chars ? h('p', null, '正文规模：' + paper.fullTextSource.chars + ' 字符' + (paper.fullTextSource.truncated ? '（已结构化截断）' : '')) : null),
          listText(paper.fullTextAttempts).length ? h('details', { className: 'dsh-scholar__attempts' },
            h('summary', null, '已尝试的全文来源（' + listText(paper.fullTextAttempts).filter(row => row.ok).length + ' 成功 / ' + listText(paper.fullTextAttempts).length + ' 次尝试）'),
            h('ul', null, listText(paper.fullTextAttempts).map((row, index) => h('li', { key: index, className: row.ok ? 'dsh-scholar__attempt--ok' : 'dsh-scholar__attempt--fail' },
              h('strong', null, row.source), ' · ', localizedError(row.note), row.url ? h(SourceLink, { href: row.url }, '链接') : null)))) : null,
          paper.metadataErrors.length ? h('ul', null, paper.metadataErrors.map((error, index) => h('li', { key: index }, localizedError(error)))) : null,
          uploadError ? h('p', { className: 'dsh-scholar__upload-error', role: 'alert' }, uploadError) : null,
          h('div', { className: 'dsh-scholar__upload-zone' + (dragging ? ' dsh-scholar__upload-zone--active' : ''), onClick: pickPdf,
            onDragOver: dragOver, onDragEnter: dragOver, onDragLeave: () => setDragging(false), onDrop: dropPdf, role: 'button', tabIndex: 0,
            onKeyDown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pickPdf(); } } },
            h('strong', null, uploading ? '正在本地解析 PDF…' : '把付费墙论文的 PDF 拖到这里'),
            h('span', null, '或点击选择 .pdf；文件与提取正文仅保存在本机，随后自动重析评分、主要发现、关键实验方法与可借鉴实验设计。')))) : null);
  }
  function Field({ label, hint, wide, children }) {
    return h('label', { className: 'dsh-scholar__field' + (wide ? ' dsh-scholar__field--wide' : '') }, h('span', null, label), children, hint ? h('small', null, hint) : null);
  }
  function Preferences({ data, onSaved, notify }) {
    const [draft, setDraft] = useState(data.preferences);
    const [dirty, setDirty] = useState(false);
    const [busy, setBusy] = useState(false);
    const [authorsDraft, setAuthorsDraft] = useState(() => followedAuthorsText(data.followedAuthors));
    const [authorsDirty, setAuthorsDirty] = useState(false);
    const saving = useRef(false);
    const editGeneration = useRef(0);
    const authorsGeneration = useRef(0);
    useEffect(() => { if (!dirty) setDraft(data.preferences); }, [data.preferences, dirty]);
    useEffect(() => { if (!authorsDirty) setAuthorsDraft(followedAuthorsText(data.followedAuthors)); }, [data.followedAuthors, authorsDirty]);
    const update = (key, value) => { editGeneration.current += 1; setDraft(previous => ({ ...previous, [key]: value })); setDirty(true); };
    const models = useMemo(() => listText(data.modelCatalog?.groups).flatMap(group => listText(group.models).map(model => ({ provider: group.id, id: model.id, label: `${group.name || group.id} / ${model.name || model.id}` }))), [data.modelCatalog]);
    const selectedModel = draft.modelProvider + '\n' + draft.modelId;
    const save = async () => {
      if (saving.current) return;
      saving.current = true;
      const generation = editGeneration.current;
      setBusy(true);
      try {
        await call('savePreferences', { preferences: draft });
        if (editGeneration.current === generation) setDirty(false);
        await onSaved();
        notify(editGeneration.current === generation ? '设置已保存；新邮件和分析任务会使用最新设置。' : '已保存刚才的设置；页面里仍有未保存的新修改，请再次保存。');
      } catch (error) { notify(error.message, true); }
      finally { saving.current = false; setBusy(false); }
    };
    const saveAuthors = async () => {
      if (saving.current) return;
      saving.current = true;
      const generation = authorsGeneration.current;
      setBusy(true);
      try {
        const authors = parseFollowedAuthorsText(authorsDraft);
        await call('saveFollowedAuthors', { authors });
        if (authorsGeneration.current === generation) setAuthorsDirty(false);
        await onSaved();
        notify(authorsGeneration.current === generation ? '关注作者白名单已保存，并会用于后续新邮件和回填。' : '已保存刚才的白名单；页面中还有未保存的新修改。');
      } catch (error) { notify(error.message, true); }
      finally { saving.current = false; setBusy(false); }
    };
    return h('div', { className: 'dsh-scholar__settings' },
      h('section', null, h('h2', null, '关注作者与邮件过滤'),
        h('p', null, '只保留白名单作者的新文章，以及引用这些作者论文的新文献；推荐文章、相关研究和关键词快讯会被丢弃。'),
        data.filterInfo?.hiddenLegacy ? h('p', null, `${data.filterInfo.hiddenLegacy} 篇历史未验证条目保留在本地数据库中，但默认不在有效文献库展示。`) : null,
        h(Field, { label: '关注作者及常见缩写', wide: true, hint: '每行一位：规范姓名 | 缩写1, 缩写2。规范姓名会写入引用图谱的 target_author。' },
          h('textarea', { className: 'dsh-scholar__authors', rows: 6, value: authorsDraft, onChange: event => { authorsGeneration.current += 1; setAuthorsDraft(event.target.value); setAuthorsDirty(true); } })),
        h('p', null, h('small', null, '独立配置文件：' + (data.followedAuthors?.path || '读取中'))),
        data.followedAuthors?.error ? h('p', { role: 'alert' }, data.followedAuthors.error) : null,
        h('div', { className: 'dsh-scholar__actions' }, h(Button, { primary: true, disabled: busy || !authorsDirty, onClick: saveAuthors }, busy ? '保存中…' : '保存作者白名单'))),
      h('section', null, h('h2', null, 'Google Scholar 监听'),
        h('div', { className: 'dsh-scholar__fields' },
          h(Field, { label: '启用新邮件自动分析', hint: '首次扫描只建立基线；手动导入或旧邮件不会在后台自动分析。' },
            h('span', { className: 'dsh-scholar__check' }, h('input', { type: 'checkbox', checked: !!draft.enabled, onChange: event => update('enabled', event.target.checked) }), '仅处理匹配发件人的新邮件')),
          h(Field, { label: '邮箱账号', hint: data.accounts.length ? '账号在「设置 → 邮箱授权」中连接。' : '请先在「设置 → 邮箱授权」连接 Gmail。' },
            h('select', { value: draft.account, onChange: event => update('account', event.target.value) }, !data.accounts.includes(draft.account) ? h('option', { value: draft.account }, draft.account || '未配置') : null, data.accounts.map(name => h('option', { key: name, value: name }, name)))),
          h(Field, { label: '监听文件夹' }, h('input', { value: draft.folder, onChange: event => update('folder', event.target.value) })),
          h(Field, { label: '发件人白名单', hint: '多个地址以逗号或换行分隔；默认只接受 Google Scholar 推荐邮件。', wide: true },
            h('input', { value: draft.senders.join(', '), onChange: event => update('senders', event.target.value.split(/[\n,]/).map(item => item.trim()).filter(Boolean)) })),
          h(Field, { label: '轮询间隔（秒，600 = 10 分钟）' }, h('input', { type: 'number', min: 30, max: 3600, value: draft.pollSeconds, onChange: event => update('pollSeconds', Number(event.target.value)) })),
          h(Field, { label: '每封邮件最多论文数' }, h('input', { type: 'number', min: 1, max: 50, value: draft.maxPapersPerEmail, onChange: event => update('maxPapersPerEmail', Number(event.target.value)) })),
          h(Field, { label: '分析超时（秒）' }, h('input', { type: 'number', min: 30, max: 1800, value: draft.analysisTimeoutSeconds, onChange: event => update('analysisTimeoutSeconds', Number(event.target.value)) })),
          h(Field, { label: '最大尝试次数' }, h('input', { type: 'number', min: 1, max: 10, value: draft.maxAttempts, onChange: event => update('maxAttempts', Number(event.target.value)) })))),
      h('section', null, h('h2', null, '个性化研究设置'),
        h('div', { className: 'dsh-scholar__fields' },
          h(Field, { label: '研究方向', wide: true, hint: '自由填写你的研究问题、体系与目标，不会硬编码到源码。' }, h('textarea', { value: draft.researchDirections, onChange: event => update('researchDirections', event.target.value) })),
          h(Field, { label: '关键词', wide: true }, h('input', { value: draft.keywords, onChange: event => update('keywords', event.target.value) })),
          h(Field, { label: '分析语言', hint: '新分析使用的自然语言；原论文标题、作者姓名、DOI 与来源链接不会改变。' },
            h('select', { value: draft.analysisLanguage || 'zh-CN', onChange: event => update('analysisLanguage', event.target.value) },
              h('option', { value: 'zh-CN' }, '中文（默认）'), h('option', { value: 'en' }, 'English'))),
          h(Field, { label: '使用的模型', hint: data.modelCatalog?.available ? '留空沿用 DSH 默认模型；此处仅影响论文分析会话。' : '模型目录暂不可用；可选择默认模型，已有分析不受影响。' },
            h('select', { value: selectedModel, onChange: event => { const [provider, ...parts] = event.target.value.split('\n'); editGeneration.current += 1; setDraft(previous => ({ ...previous, modelProvider: provider, modelId: parts.join('\n') })); setDirty(true); } },
              h('option', { value: '\n' }, 'DSH 默认模型'),
              selectedModel !== '\n' && !models.some(model => model.provider + '\n' + model.id === selectedModel) ? h('option', { value: selectedModel }, `${draft.modelProvider} / ${draft.modelId}`) : null,
              models.map(model => h('option', { key: model.provider + '\n' + model.id, value: model.provider + '\n' + model.id }, model.label)))),
          h(Field, { label: '文献分析 Prompt（附加要求）', wide: true }, h('textarea', { value: draft.analysisPrompt, onChange: event => update('analysisPrompt', event.target.value) })),
          h(Field, { label: '相关性评分标准', wide: true }, h('textarea', { value: draft.relevanceRubric, onChange: event => update('relevanceRubric', event.target.value) })),
          h(Field, { label: '报告生成目录', hint: '绝对路径；留空使用当前 profile 的 Scholar reports 目录。', wide: true }, h('input', { value: draft.reportDir, placeholder: '/path/to/scholar-reports', onChange: event => update('reportDir', event.target.value) })),
          h(Field, { label: '公共 API 联系信息（可选）', hint: '留空不伪造身份；填写真实邮箱可便于 Crossref/NCBI 识别合规调用。', wide: true }, h('input', { value: draft.metadataContact, onChange: event => update('metadataContact', event.target.value) })))),
      h('section', null, h('h2', null, '全文获取与本地 PDF'),
        h('p', null, '自动全文瀑布流依次尝试：Europe PMC 开放 XML → OpenAlex / Unpaywall → arXiv / bioRxiv / medRxiv / ChemRxiv → Semantic Scholar；全部失败时保留真实摘要并如实标注证据范围。'),
        h('div', { className: 'dsh-scholar__fields' },
          h(Field, { label: 'Unpaywall 联系邮箱（可选）', wide: true, hint: 'Unpaywall 要求使用真实邮箱合规请求；留空即跳过该来源，插件不会伪造邮箱，也不影响其它来源。' },
            h('input', { type: 'email', autoComplete: 'email', value: draft.unpaywallEmail || '', placeholder: 'you@example.org', onChange: event => update('unpaywallEmail', event.target.value) }))),
        h('p', null, h('small', null, '文献卡片支持「上传 PDF 全文分析」或直接拖拽 .pdf 到卡片：文件仅写入本机 profile 的 Scholar 数据目录，正文只送入本机 DSH 分析会话，绝不写入 Supabase。')),
        h('p', null, h('small', null, 'PDF 解析优先使用内置 pdf.js；缺失时回退到 pdftotext 或 PyMuPDF，并会明确提示所需依赖。'))),
      h('div', { className: 'dsh-scholar__actions' }, h(Button, { primary: true, disabled: busy || !dirty, onClick: save }, busy ? '保存中…' : '保存文献设置')),
      h('section', null, h('h2', null, '后台任务与订阅'),
        h('p', null, `邮件订阅：${data.subscription?.enabled ? '已启用' : '未启用'}；注册消费者：${(data.subscription?.registered || []).join(', ') || '无'}`),
        h('p', null, `论文 ${data.status.papers} 篇，未读 ${data.status.unread} 篇，待处理任务 ${(data.status.jobs.pending || 0) + (data.status.jobs.running || 0) + (data.status.jobs.retry || 0)} 项。`),
        data.subscription?.lastError || data.workerError ? h('p', { role: 'alert' }, data.subscription?.lastError || data.workerError) : null,
        h('small', null, 'emailTasks 是 best-effort 通知；SQLite 负责任务重试和恢复，但无法还原邮箱窗口之外已经丢失的通知。')));
  }
  function Workbench({ initialTab = 'library' }) {
    const [tab, setTab] = useState(initialTab);
    const [search, setSearch] = useState('');
    const [status, setStatus] = useState('');
    const [favorite, setFavorite] = useState(false);
    const [unread, setUnread] = useState(false);
    const [data, setData] = useState(null);
    const [lastRefresh, setLastRefresh] = useState(null);
    const [loadError, setLoadError] = useState('');
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [expanded, setExpanded] = useState(null);
    const [originalKey, setOriginalKey] = useState(null);
    const [manualTitle, setManualTitle] = useState('');
    const [manualUrl, setManualUrl] = useState('');
    const [busy, setBusy] = useState(false);
    const [toast, setToast] = useState(null);
    const loadGeneration = useRef(0);
    const loadAbort = useRef(null);
    const pendingActions = useRef(new Set());
    const notify = useCallback((message, isError = false) => { setNotice(message); setError(isError ? message : ''); }, []);
    const load = useCallback(async (silent = false) => {
      const generation = ++loadGeneration.current;
      loadAbort.current?.abort();
      const controller = new AbortController();
      loadAbort.current = controller;
      if (!silent) setBusy(true);
      try {
        const next = await query({ search, status, favorite: favorite ? 1 : 0, unread: unread ? 1 : 0, limit: 100, sort: 'author' }, controller.signal);
        if (generation !== loadGeneration.current) return;
        setData(next);
        setLastRefresh(new Date());
        // Every current successful load clears the loading failure only. A silent
        // poll must not erase a distinct, just-seen action error.
        setLoadError('');
      } catch (reason) {
        if (generation === loadGeneration.current && reason.name !== 'AbortError') setLoadError(reason.message);
      } finally {
        if (!silent && generation === loadGeneration.current) setBusy(false);
      }
    }, [search, status, favorite, unread]);
    useEffect(() => {
      const timeout = setTimeout(() => { void load(); }, search ? 250 : 0);
      const interval = setInterval(() => { void load(true); }, 10000);
      return () => {
        clearTimeout(timeout); clearInterval(interval);
        loadGeneration.current += 1;
        loadAbort.current?.abort();
      };
    }, [load]);
    useEffect(() => {
      if (!toast) return undefined;
      const timer = setTimeout(() => setToast(null), 4000);
      return () => clearTimeout(timer);
    }, [toast]);
    const action = async (name, payload) => {
      const key = JSON.stringify([name, payload.id, payload.title, payload.url, payload.read, payload.favorite, payload.authors]);
      if (pendingActions.current.has(key)) return;
      pendingActions.current.add(key);
      try {
        const value = await call(name, payload);
        setError('');
        if (name === 'exportMarkdown') setNotice('Markdown 报告已生成：' + value.path);
        if (name === 'setFavorite') setNotice(value.favorite ? '已收藏论文。' : '已取消收藏。');
        if (name === 'setRead') setNotice(value.readAt ? '已标为已读。' : '已标为未读。');
        if (name === 'saveCorrespondingAuthors') setNotice('通讯作者已保存，并会同步到导图和报告。');
        if (name === 'reanalyze' || name === 'retry') setNotice(value.queued ? '已加入分析队列，可能产生模型用量。' : '这篇论文已在分析或排队中，没有重复发起任务。');
        if (name === 'importPaper') { setManualUrl(''); setNotice(value.duplicate ? '这篇论文已在库中，没有重复创建或调用模型；需要更新分析请点击重析。' : '论文已加入分析队列，可能产生模型用量；稍后回来看结果。'); }
        if (name === 'dismiss') setToast({ message: '已移入回收站', undoId: payload.id });
        if (name === 'restore') setToast({ message: '已恢复文献' });
        if (name === 'deleteForever') setToast({ message: '已彻底删除，后续同步不会重新拉回' });
        if (name === 'emptyTrash') setToast({ message: '已清空回收站，共 ' + value.deleted + ' 篇；后续同步不会重新拉回' });
        if (name === 'saveNote') setToast({ message: '备注已保存' });
        await load(true);
        return value;
      } catch (reason) { notify(reason.message, true); return undefined; }
      finally { pendingActions.current.delete(key); }
    };
    const upload = useCallback(async (paperId, file) => {
      setNotice('正在本机解析 PDF 全文并触发重新分析…');
      try {
        const value = await uploadPdfToHost(paperId, file);
        setError('');
        setNotice('已在本地解析 ' + value.chars + ' 字符（' + value.pages + ' 页，' + value.method + ' 提取）。' +
          (value.analysisQueued ? '已触发重新分析。' : '分析任务正在运行，本轮结束后会自动再分析一次。') +
          ' 原始 PDF 未上传到任何云端或 Supabase。');
        await load(true);
        return value;
      } catch (reason) { notify(reason.message, true); throw reason; }
    }, [load, notify]);
    const items = data?.papers?.items || [];
    const unreadPapers = items.filter(paper => !paper.readAt);
    const favoritePapers = items.filter(paper => paper.favorite);
    const trashCount = Number(data?.trashCount || 0);
    const original = originalKey ? citationMapModel(items).groups.flatMap(group => group.mids).find(mid => mid.key === originalKey) : null;
    const closeOriginal = useCallback(() => setOriginalKey(null), []);
    const groups = authorGroups(items);
    const openPaper = useCallback(paperId => {
      setExpanded(paperId);
      window.setTimeout(() => {
        const card = document.getElementById('paper-card-' + paperId);
        card?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        card?.classList.add('dsh-scholar__card--flash');
        window.setTimeout(() => card?.classList.remove('dsh-scholar__card--flash'), 2000);
      }, 30);
    }, []);
    const pollSeconds = Number(data?.preferences?.pollSeconds || 600);
    const pollMinutes = Math.max(1, Math.round(pollSeconds / 60));
    return h('main', { className: 'dsh-scholar', 'data-scholar-panel': tab },
      h('header', { className: 'dsh-scholar__header' },
        h('div', null, h('h1', null, 'Google Scholar 文献追踪'), h('p', null, '只保留关注作者的新文章及其新引用；推荐、相关研究和关键词快讯会被过滤。')),
        h('div', { className: 'dsh-scholar__actions' },
          h(Button, { active: tab === 'library', onClick: () => setTab('library') }, '未读导图'),
          h(Button, { active: tab === 'favorites', onClick: () => setTab('favorites') }, '★ 收藏文献' + (favoritePapers.length ? ' ' + favoritePapers.length : '')),
          h(Button, { active: tab === 'trash', onClick: () => setTab('trash') }, '回收站' + (trashCount ? ' ' + trashCount : '')),
          h(Button, { active: tab === 'settings', onClick: () => setTab('settings') }, '文献设置'))),
      tab === 'settings' ? h('div', { className: 'dsh-scholar__status' + (error || loadError ? ' dsh-scholar__status--error' : ''), role: error || loadError ? 'alert' : 'status' },
        error || loadError || notice || (data ? '修改后点击底部“保存文献设置”；普通邮件发送功能不会在此处开启。' : '正在读取文献设置…')) : null,
      tab === 'settings' && data ? h(Preferences, { data, onSaved: () => load(true), notify }) : null,
      tab === 'settings' && !data ? h('div', { className: 'dsh-scholar__empty' }, '设置暂时无法读取。请检查插件状态后重试。', h('div', { className: 'dsh-scholar__actions' }, h(Button, { onClick: () => load() }, '重试加载设置'))) : null,
      tab === 'favorites' ? h(FavoritesView, { papers: favoritePapers, expanded, onExpand: setExpanded, onAction: action, onUpload: upload }) : null,
      tab === 'trash' ? h(TrashView, { papers: data?.trashPapers?.items || [], onAction: action }) : null,
      tab === 'library' ? h(React.Fragment, null,
        h('div', { className: 'dsh-scholar__syncbar', role: 'status' },
          h('span', { className: 'dsh-scholar__sync-dot', 'aria-hidden': 'true' }),
          h('span', null, 'Gmail 每 ' + pollMinutes + ' 分钟自动检查新邮件；新发现作者自动加入关注白名单。'),
          h('span', { className: 'dsh-scholar__sync-time' }, lastRefresh ? '上次刷新 ' + lastRefresh.toLocaleTimeString('zh-CN', { hour12: false }) : '正在读取…'),
          h(Button, { quiet: true, disabled: busy, onClick: () => load() }, busy ? '刷新中…' : '立即刷新'),
          data?.followedAuthors?.recentDiscoveries?.length ? h('span', { className: 'dsh-scholar__new-author', title: '最近自动发现的关注作者' }, '自动关注：' + data.followedAuthors.recentDiscoveries.slice(0, 3).map(row => row.name).join('、')) : null),
        h('button', { type: 'button', className: 'dsh-scholar__favorite-entry', onClick: () => setTab('favorites') },
          h('span', { className: 'dsh-scholar__favorite-star', 'aria-hidden': 'true' }, '★'),
          h('span', null, h('strong', null, '我的收藏文献'), h('small', null, favoritePapers.length ? '已收藏 ' + favoritePapers.length + ' 篇 · 点击进入收藏汇总' : '点击文献卡片的 ☆ 收藏，在这里集中阅读')),
          h('span', { className: 'dsh-scholar__favorite-go' }, '查看收藏 →')),
        // The automatic sync stays in the header above: the old bulky search,
        // manual-import and count toolbar is intentionally not rendered here.
        (error || loadError || notice) ? h('div', {
          className: 'dsh-scholar__status' + ((error || loadError) ? ' dsh-scholar__status--error' : ''),
          role: (error || loadError) ? 'alert' : 'status',
        }, error || loadError || notice) : null,
        h(CitationMap, { papers: unreadPapers, dismissedPapers: data?.trashPapers?.items || [], onOpen: openPaper, onOpenOriginal: mid => setOriginalKey(mid.key) }),
        groups.length ? h(React.Fragment, null,
          h('div', { className: 'dsh-scholar__details-title', id: 'paper-details' }, h('div', null, h('h2', null, '详细文献汇总'), h('p', null, '摘要、研究背景、方法证据与来源保留在这里；导图节点只显示精简标题。'))),
          h('div', { className: 'dsh-scholar__list' }, groups.map(group => h('section', { className: 'dsh-scholar__group', key: group.author, 'data-author': group.author },
            h('h2', { className: 'dsh-scholar__group-heading' }, `${group.author}（${group.papers.length} 篇）`),
            group.papers.map(paper => h(PaperCard, { key: paper.id, paper, expanded: expanded === paper.id,
              onExpand: () => { const next = expanded === paper.id ? null : paper.id; setExpanded(next); if (next && !paper.readAt) void action('setRead', { id: paper.id, read: true }); }, onAction: action, onUpload: upload })))) )) : h('div', { className: 'dsh-scholar__empty' },
          busy ? '正在检索文献…' : data ? '暂时没有有效文献。只有关注作者的新文章及其新引用会进入；历史未验证条目默认隐藏。' : '正在连接本地文献服务…'),
        data?.status?.lastError ? h('div', { className: 'dsh-scholar__notice' }, '最近错误：' + data.status.lastError) : null) : null,
      original ? h(OriginalDialog, { original, onClose: closeOriginal, onOpenPaper: openPaper, onAction: action }) : null,
      toast ? h('div', { className: 'dsh-scholar__toast', role: 'status' },
        h('span', null, toast.message),
        toast.undoId ? h(Button, { quiet: true, onClick: () => action('restore', { id: toast.undoId }) }, '撤销') : null,
        h('button', { type: 'button', className: 'dsh-scholar__toast-close', onClick: () => setToast(null), 'aria-label': '关闭提示' }, '×')) : null);
  }
  const BoundaryBase = typeof React.Component === 'function' ? React.Component : class { constructor(props) { this.props = props; this.state = {} } setState(next) { this.state = { ...this.state, ...next } } };
  class ScholarBoundary extends BoundaryBase {
    constructor(props) {
      super(props);
      this.state = { error: null, componentStack: '' };
    }
    static getDerivedStateFromError(error) {
      return { error };
    }
    componentDidCatch(error, info) {
      this.setState({ componentStack: info?.componentStack || '' });
      console.error('Scholar workbench render failed', error, info);
    }
    render() {
      if (this.state.error) {
        return h('main', { className: 'dsh-scholar' },
          h('header', { className: 'dsh-scholar__header' }, h('div', null, h('h1', null, '文献追踪'), h('p', null, '界面渲染暂时失败，数据没有被删除。'))),
          h('div', { className: 'dsh-scholar__notice dsh-scholar__fatal', role: 'alert' },
            h('strong', null, '界面组件错误：'),
            h('code', null, this.state.error?.message || String(this.state.error)),
            this.state.componentStack ? h('details', null, h('summary', null, '组件调用栈'), h('pre', null, this.state.componentStack)) : null),
          h('div', { className: 'dsh-scholar__actions' }, h(Button, { primary: true, onClick: () => this.setState({ error: null }) }, '重新渲染')));
      }
      return this.props.children;
    }
  }
  function ScholarWorkbench(props) {
    return h(ScholarBoundary, null, h(Workbench, props));
  }
  ScholarWorkbench.citationMapModel = citationMapModel;
  ScholarWorkbench.defaultCitationCollapse = defaultCitationCollapse;
  ScholarWorkbench.OriginalDialog = OriginalDialog;
  ScholarWorkbench.FavoritesView = FavoritesView;
  ScholarWorkbench.PaperCard = PaperCard;
  ScholarWorkbench.TrashView = TrashView;
  ScholarWorkbench.Workbench = Workbench;
  function bootstrap(ctx, { ordinary, accountsOnly }) {
    // Keep the upstream synchronous fallback for old/headless Client runtimes.
    // In a real DSH browser fetch and DOM exist, so research mode can be verified
    // against the Host before mounting either workbench.
    if (typeof fetch !== 'function' || typeof AbortController === 'undefined' || typeof document === 'undefined') {
      ordinary();
      return;
    }
    let disposed = false;
    const controller = new AbortController();
    ctx.effect(() => () => { disposed = true; controller.abort(); });
    ctx.effect(() => {
      const style = document.createElement('style');
      style.dataset.plugin = 'dsh-email-scholar';
      style.textContent = SCHOLAR_CSS;
      document.head.appendChild(style);
      return () => style.remove();
    }, 'dsh-email: scholar styles');
    let accountsRegistered = false;
    const ensureAccounts = () => { if (!accountsRegistered) { accountsRegistered = true; accountsOnly(); } };
    const recovery = message => {
      function ScholarRecovery() {
        return h('main', { className: 'dsh-scholar' },
          h('header', { className: 'dsh-scholar__header' }, h('div', null, h('h1', null, '文献追踪'), h('p', null, '科研模式暂时无法连接本地服务。普通邮件发送和草稿功能不会因此自动开启。'))),
          h('div', { className: 'dsh-scholar__notice', role: 'alert' }, message || '请检查插件是否启用、当前页面是否仍已登录，然后重试。'),
          h(Button, { primary: true, onClick: () => { controller.abort(); bootstrap(ctx, { ordinary, accountsOnly }); } }, '重试连接'),
          h('p', null, '也可以先前往「设置 → 邮箱授权」检查账号授权。'));
      }
      W.register(ctx, { id: PAGE_ID, label: () => '文献追踪', icon: 'search', component: ScholarRecovery, order: 50 });
      ensureAccounts();
    };
    void query({ limit: 1 }, controller.signal).then(value => {
      if (disposed) return;
      if (value?.researchMode === false) { ordinary(); return; }
      if (value?.researchMode !== true) { recovery('无法确认科研模式的状态，请重试。'); return; }
      W.register(ctx, { id: PAGE_ID, label: () => '文献追踪', icon: 'search', component: ScholarWorkbench, order: 50 });
      ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'dsh-email-scholar', order: 44, label: () => '文献追踪', inject: () => ({}) }, function ScholarSettings() { return h(ScholarWorkbench, { initialTab: 'settings' }); }));
      ensureAccounts();
    }).catch(error => {
      if (disposed || error.name === 'AbortError') return;
      // An older host without this optional route retains the original package UX.
      if (error.status === 404) ordinary();
      else recovery(error.message || '科研服务连接失败，请重试。');
    });
  }
  return { bootstrap, Workbench };
})();
