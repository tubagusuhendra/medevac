import { useEffect, useRef, useState } from 'react'
import type { Map as LMap, Marker, Circle } from 'leaflet'

/**
 * OpenStreetMap tiles (free, no key). OSMF tile policy: keep the URL configurable, always show the
 * attribution, send a Referer (nginx `Referrer-Policy`), no prefetch/offline tiles.
 * https://operations.osmfoundation.org/policies/tiles/
 */
const TILE_URL = import.meta.env.VITE_MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
const ZOOM = 13

const osmLink = (lat: number, lng: number) => `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=15/${lat}/${lng}`

type Props = {
  lat: number | null
  lng: number | null
  accuracyM?: number | null
  /** Set = editable: click the map or drag the pin to pick a point. */
  onPick?: (lat: number, lng: number) => void
  /** Tailwind height class; phones get a lower map. */
  height?: string
}

/** One pin + accuracy circle. Leaflet is loaded on first render of a map, not in the main bundle. */
export function LocationMap({ lat, lng, accuracyM, onPick, height = 'h-60 max-md:h-50' }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const map = useRef<{ map: LMap; pin: Marker; circle: Circle } | null>(null)
  const pick = useRef(onPick)
  useEffect(() => {
    pick.current = onPick
  }, [onPick])
  const [tilesFailed, setTilesFailed] = useState(false)
  const [ready, setReady] = useState(0) // bumps once the async map exists
  const has = lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng)

  useEffect(() => {
    if (!has || !box.current || map.current) return
    let cancelled = false
    void Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')]).then(([{ default: L }]) => {
      if (cancelled || !box.current) return
      const m = L.map(box.current).setView([lat, lng], ZOOM)
      L.tileLayer(TILE_URL, { attribution: ATTRIBUTION, maxZoom: 19 })
        .on('tileerror', () => setTilesFailed(true))
        .on('tileload', () => setTilesFailed(false))
        .addTo(m)
      // divIcon: no marker image files to bundle.
      const icon = L.divIcon({ className: '', html: '<div class="size-4 rounded-full border-2 border-white bg-red-600 shadow"></div>', iconSize: [16, 16] })
      const pin = L.marker([lat, lng], { icon, draggable: !!pick.current, keyboard: false }).addTo(m)
      const circle = L.circle([lat, lng], { radius: 0, weight: 1, color: '#0f5f58' }).addTo(m)
      pin.on('dragend', () => {
        const p = pin.getLatLng()
        pick.current?.(p.lat, p.lng)
      })
      m.on('click', (e) => pick.current?.(e.latlng.lat, e.latlng.lng))
      map.current = { map: m, pin, circle }
      setReady((n) => n + 1)
    })
    return () => {
      cancelled = true
    }
  }, [has, lat, lng])

  // Follow prop changes (new GPS fix, typed coordinates) without re-creating the map.
  useEffect(() => {
    const cur = map.current
    if (!cur || !has) return
    cur.pin.setLatLng([lat, lng])
    cur.circle.setLatLng([lat, lng]).setRadius(accuracyM ?? 0)
    if (!cur.map.getBounds().contains([lat, lng])) cur.map.panTo([lat, lng])
    if (cur.pin.dragging) {
      if (onPick) cur.pin.dragging.enable()
      else cur.pin.dragging.disable()
    }
  }, [ready, has, lat, lng, accuracyM, onPick])

  useEffect(
    () => () => {
      map.current?.map.remove()
      map.current = null
    },
    [],
  )

  if (!has) return <p className="flex h-24 items-center justify-center rounded-lg bg-page text-sm text-label">Koordinat belum tersedia.</p>

  return (
    <div>
      <div ref={box} role="region" aria-label="Peta lokasi" className={`${height} z-0 w-full rounded-lg bg-slate-200`} />
      {tilesFailed && <p className="mt-1 text-xs text-amber-700">Peta tidak dapat dimuat (koneksi). Koordinat tetap tersimpan.</p>}
      <a href={osmLink(lat, lng)} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-xs text-primary underline">
        Buka di OpenStreetMap
      </a>
    </div>
  )
}
