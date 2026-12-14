import { useEffect, useRef } from 'react';
import { useDisruptions, useMapEntities } from '../../api/queries';
import { useSession } from '../../app/Session';
import { useLanes } from '../../map/lanes';
import { useChokepoints } from '../../map/Chokepoints';

const rad = Math.PI / 180;

// Orthographic projection of the same Natural Earth mask used by the map.
// Draw only the visible hemisphere. No tile requests or third-party renderer.
function paint(canvas: HTMLCanvasElement, mask: HTMLImageElement, center: number[], lines: number[][][], marker?: number[]) {
  const ctx = canvas.getContext('2d');
  const tmp = document.createElement('canvas');
  tmp.width = 1440;
  tmp.height = 720;
  const raster = tmp.getContext('2d');
  if (!ctx || !raster) return;
  raster.drawImage(mask, 0, 0, tmp.width, tmp.height);
  const pixels = raster.getImageData(0, 0, 1440, 720).data;
  const [lon, lat] = center;
  const sin = Math.sin(lat * rad), cos = Math.cos(lat * rad);
  const project = ([x, y]: number[]) => {
    const a = (x - lon) * rad, b = y * rad;
    const u = Math.cos(b) * Math.cos(a);
    return [Math.cos(b) * Math.sin(a), sin * u - cos * Math.sin(b), sin * Math.sin(b) + cos * u];
  };
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, 1200, 1200);
  ctx.translate(600, 600);
  ctx.scale(590, 590);
  function dot(x: number, y: number, radius: number) {
    ctx!.beginPath();
    ctx!.arc(x, y, radius, 0, 2 * Math.PI);
  }
  function path(points: number[][]) {
    let move = true;
    ctx!.beginPath();
    for (const p of points) {
      const [x, y, z] = project(p);
      if (z <= 0) { move = true; continue; }
      if (move) ctx!.moveTo(x, y);
      else ctx!.lineTo(x, y);
      move = false;
    }
    ctx!.stroke();
  }
  const ocean = ctx.createRadialGradient(-.35,-.36,.1,0,0,1);
  ocean.addColorStop(0,'#201c19');
  ocean.addColorStop(.92,'#0b0b0d');
  ocean.addColorStop(1,'#211b18');
  dot(0,0,1);
  ctx.fillStyle = ocean;
  ctx.fill();
  ctx.strokeStyle = '#9b8d78';
  ctx.lineWidth = .002;
  ctx.stroke();
  ctx.strokeStyle = '#ffffff24';
  for (let i=-180;i<180;i+=20) path(Array.from({length:181},(_,j)=>[i,j-90]));
  for (let i=-80;i<=80;i+=20) path(Array.from({length:361},(_,j)=>[j-180,i]));
  for (let y=-89;y<90;y+=.85) {
    const n = Math.ceil(425*Math.cos(y*rad));
    for (let j=0;j<n;j++) {
      const x = 360*j/n-180;
      const [u,v,z] = project([x,y]);
      if (z<=0 || pixels[4*(Math.floor((90-y)*4)*1440+Math.floor((x+180)*4))]>127) continue;
      ctx.fillStyle = 'rgba(255,183,54,'+(.24+z*.76)+')';
      dot(u,v,.0028+.0021*z);
      ctx.fill();
    }
  }
  ctx.strokeStyle = '#ff8616';
  ctx.lineWidth = .008;
  ctx.lineJoin = 'round';
  for (const line of lines) {
    if (!line.length) continue;
    path(line);
    for (const point of [line[0],line[line.length-1]]) {
      const [x,y,z] = project(point);
      if (z>0) { dot(x,y,.016); ctx.fillStyle='#ff9420'; ctx.fill(); }
    }
  }
  if (marker) {
    const [x,y,z] = project(marker);
    if (z>0) {
      dot(x,y,.065); ctx.fillStyle='#ff8a1550'; ctx.fill();
      dot(x,y,.032); ctx.fillStyle='#ff9018'; ctx.fill(); ctx.strokeStyle='#271505'; ctx.stroke();
    }
  }
}

export function Globe({ gate, point }: { gate?: string; point?: number[] | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { workspace } = useSession();
  const places = useMapEntities(workspace.id);
  const disruptions = useDisruptions();
  const lanes = useLanes(places.data, disruptions.data);
  const gates = useChokepoints();
  const marker = gates.find(g => g.id === gate)?.at ?? point;
  const x = marker?.[0], y = marker?.[1];
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof CanvasRenderingContext2D === 'undefined') return;
    const image = new Image();
    image.onload = () => {
      const focus = x != null && y != null ? [x,y] : undefined;
      const routes = Array.from(lanes?.routes ?? []).filter(([id]) => !gate || lanes?.passes.get(id)?.includes(gate));
      const center = focus ? [focus[0]+12, Math.min(68,Math.max(-68,focus[1]-6))] : [55,20];
      paint(el,image,center,routes.slice(0,8).map(([,line])=>line.geometry.coordinates),focus);
    };
    image.src = '/globe/water.png';
    return () => { image.onload = null; };
  }, [gate, lanes, x, y]);
  return <canvas ref={ref} className="ed-globe" width="1200" height="1200" aria-hidden="true" />;
}
