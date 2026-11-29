// Only these block types become elements. All Markdown content stays React text.
function parseBlocks(lines) {
  const blocks = []
  let current
  for (const line of lines) {
    const text = line.trim()
    if (!text) { current = null; continue }
    const heading = /^(#{1,6})\s+(.+)$/.exec(text)
    if (heading) {
      blocks.push({type: 'heading', level: heading[1].length, text: heading[2]})
      current = null
      continue
    }
    const item = /^(?:[-+*]|(\d{1,9})[.)])\s+(.+)$/.exec(text)
    if (item) {
      const type = item[1] === undefined ? 'ul' : 'ol'
      if (current?.type !== type) {
        current = {type, items: []}
        if (type === 'ol') current.start = Number(item[1])
        blocks.push(current)
      }
      current.items.push(item[2])
      continue
    }
    if (current?.items) {
      current.items[current.items.length - 1] += ' ' + text
    } else if (current?.type === 'paragraph') {
      current.text += ' ' + text
    } else {
      current = {type: 'paragraph', text}
      blocks.push(current)
    }
  }
  return blocks
}

export function collectUpdates(files) {
  return Object.entries(files).map(([path, markdown]) => {
    const id = path.split('/').at(-1).replace(/\.md$/i, '')
    const name = /^(\d{4}-\d{2}-\d{2})(?:-([01]\d[0-5]\d|2[0-3][0-5]\d))?-(.+)$/.exec(id)
    const date = name?.[1] ?? ''
    const titleAndBody = parseBlocks(markdown.replace(/^\uFEFF/, '').split(/\r?\n/))
    const title = titleAndBody[0]?.level === 1 ? titleAndBody.shift().text : id
    return {
      id, title, date, time: name?.[2] ?? '', blocks: titleAndBody,
      commit: name && /^[a-f\d]{7,40}$/i.test(name[3]) ? name[3] : '',
    }
  }).sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time) || a.id.localeCompare(b.id))
}
