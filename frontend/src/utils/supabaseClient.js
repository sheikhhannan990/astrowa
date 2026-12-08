import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase environment variables. Please check your .env file.')
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'astrowa.auth' },
})

// Supabase returns at most 1000 rows per request; page through with
// .range() for lists that can be bigger (e.g. two weeks of orders).
export async function fetchPaged(buildQuery, maxRows = 20000) {
  const rows = []
  for (let from = 0; from < maxRows; from += 1000) {
    const { data, error } = await buildQuery(from, from + 999)
    if (error) throw error
    rows.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return rows
}

// Short-lived links for files in private storage buckets (payment proofs,
// and WhatsApp media once that bucket is made private). Cached per path.
const signedCache = new Map()
export async function signedUrl(bucket, path, seconds = 3600) {
  const key = `${bucket}/${path}`
  const hit = signedCache.get(key)
  if (hit && hit.expires > Date.now() + 60000) return hit.url
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, seconds)
  if (error || !data?.signedUrl) throw error || new Error('No link')
  signedCache.set(key, { url: data.signedUrl, expires: Date.now() + seconds * 1000 })
  return data.signedUrl
}

// "https://…/storage/v1/object/public/whatsapp-media/image/x.jpg" → ["whatsapp-media", "image/x.jpg"]
export function storagePathFromPublicUrl(url) {
  const m = /\/storage\/v1\/object\/(?:public|sign)\/([^/]+)\/([^?]+)/.exec(url || '')
  return m ? [m[1], decodeURIComponent(m[2])] : null
}
