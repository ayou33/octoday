const originalFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith('http://127.0.0.1:')) return originalFetch(url, init)
  if (String(url) !== 'https://api.openai.com/v1/models') throw Error('Unexpected external request')
  const token = new Headers(init?.headers).get('Authorization')
  const id = token === 'Bearer secret-test' ? 'saved' : token === 'Bearer secret-draft' ? 'draft' : ''
  return id ? Response.json({ data: [{ id }] }) : new Response(null, { status: 401 })
}
