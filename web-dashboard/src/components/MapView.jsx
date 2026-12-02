import React, { useEffect, useRef } from 'react';
import L from 'leaflet';

const STATE_STYLES = {
  normal: { color: '#10b981', fill: '#10b981', label: 'Normal (Online)', pulse: false },
  alert_active: { color: '#ef4444', fill: '#ef4444', label: 'Alert Active', pulse: true },
  alert_acknowledged: { color: '#f59e0b', fill: '#f59e0b', label: 'Alert Acknowledged', pulse: false },
  offline: { color: '#64748b', fill: '#64748b', label: 'Offline (>5m)', pulse: false },
};

function createMarkerIcon(mapState) {
  const style = STATE_STYLES[mapState] || STATE_STYLES.offline;
  const pulseClass = style.pulse ? 'marker-pulse-red' : '';
  return L.divIcon({
    className: 'custom-device-pin',
    html: `<div class="${pulseClass}" style="width:18px;height:18px;border-radius:9999px;background:${style.fill};border:3px solid #0f172a;box-shadow:0 0 0 2px ${style.color};"></div>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  });
}

export function MapView({
  devices,
  focusTarget,
  incidentTrail = [],
  onSelectDevice,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markersLayerRef = useRef(null);
  const trailLayerRef = useRef(null);
  const hasInitialFitRef = useRef(false);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const tileUrl =
      import.meta.env.VITE_MAP_TILE_URL || 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
    const attribution =
      import.meta.env.VITE_MAP_ATTRIBUTION || '&copy; OpenStreetMap contributors';

    const map = L.map(containerRef.current, {
      center: [37.7749, -122.4194],
      zoom: 15,
      zoomControl: true,
    });

    L.tileLayer(tileUrl, {
      attribution,
      maxZoom: 19,
    }).addTo(map);

    markersLayerRef.current = L.layerGroup().addTo(map);
    trailLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const layer = markersLayerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    const bounds = [];

    for (const dev of devices) {
      if (typeof dev.lastLat !== 'number' || typeof dev.lastLng !== 'number') continue;
      bounds.push([dev.lastLat, dev.lastLng]);

      const marker = L.marker([dev.lastLat, dev.lastLng], {
        icon: createMarkerIcon(dev.mapState),
      });

      const stateText = (STATE_STYLES[dev.mapState] || STATE_STYLES.offline).label;
      marker.bindTooltip(
        `<div style="font-size:12px;"><strong>${dev.studentName || dev.id}</strong><br/>${dev.id} · ${stateText}</div>`,
        { direction: 'top', offset: [0, -8] }
      );

      marker.on('click', () => {
        onSelectDevice?.(dev);
      });

      marker.addTo(layer);
    }

    if (!hasInitialFitRef.current && bounds.length > 0 && !focusTarget) {
      hasInitialFitRef.current = true;
      if (bounds.length === 1) {
        map.setView(bounds[0], 16);
      } else {
        map.fitBounds(bounds, { padding: [50, 50], maxZoom: 16 });
      }
    }
  }, [devices, focusTarget, onSelectDevice]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusTarget) return;
    if (typeof focusTarget.lat === 'number' && typeof focusTarget.lng === 'number') {
      map.setView([focusTarget.lat, focusTarget.lng], 17, { animate: true });
    }
  }, [focusTarget]);

  useEffect(() => {
    const layer = trailLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    if (!incidentTrail || incidentTrail.length === 0) return;

    const coords = incidentTrail.map((p) => [p.latitude, p.longitude]);
    if (coords.length > 1) {
      L.polyline(coords, {
        color: '#38bdf8',
        weight: 3,
        opacity: 0.85,
        dashArray: '6 4',
      }).addTo(layer);
    }

    incidentTrail.forEach((pt, idx) => {
      const isLast = idx === incidentTrail.length - 1;
      L.circleMarker([pt.latitude, pt.longitude], {
        radius: isLast ? 6 : 4,
        color: '#0f172a',
        weight: 1.5,
        fillColor: isLast ? '#ef4444' : '#38bdf8',
        fillOpacity: 0.9,
      })
        .bindTooltip(
          `Point ${idx + 1}: ${new Date(pt.recordedAt).toLocaleTimeString()} (${pt.gpsFix ? 'Fix' : 'Last known'})`
        )
        .addTo(layer);
    });
  }, [incidentTrail]);

  return (
    <div className="relative w-full h-full min-h-[420px] rounded-xl overflow-hidden border border-slate-800">
      <div ref={containerRef} className="w-full h-full min-h-[420px]" />
      <div className="absolute bottom-3 left-3 z-[400] bg-slate-950/90 backdrop-blur border border-slate-800 rounded-lg px-3 py-2 flex flex-wrap gap-3 text-[11px] text-slate-300">
        {Object.entries(STATE_STYLES).map(([key, item]) => (
          <div key={key} className="flex items-center gap-1.5">
            <span
              className="inline-block w-2.5 h-2.5 rounded-full"
              style={{ backgroundColor: item.fill }}
            />
            <span>{item.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
