// MagicDesign 07: original packet geometry and direction.
const IDLE_LEVEL = 0.18;
const PEAK_LEVEL = 0.92;
const HALF_BOOST_BYTES_PER_SEC = 280;
const ACCELERATION_SECONDS = 0.40;
const DECELERATION_SECONDS = 0.75;
const BASE_PACKETS_PER_TRACK = 3;
const PACKET_FADE_RANGE = 0.18;

function activityForRate(bytesPerSecond) {
  const rate = Math.max(0, bytesPerSecond);
  return IDLE_LEVEL + (PEAK_LEVEL - IDLE_LEVEL) * rate / (rate + HALF_BOOST_BYTES_PER_SEC);
}

export function bindTrafficArt(popup) {
  const namespace = 'http://www.w3.org/2000/svg';
  const layer = popup.querySelector('.traffic-packets');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const flows = {
    in: { level: IDLE_LEVEL, target: IDLE_LEVEL },
    out: { level: IDLE_LEVEL, target: IDLE_LEVEL },
  };
  const tracks = Array.from(popup.querySelectorAll('.traffic-track'), (path, index) => ({
    path,
    length: path.getTotalLength(),
    flow: path.dataset.flow,
    index,
    pace: [0.94, 1.10, 0.81, 0.87, 1.06, 0.98][index],
    distance: 0,
  }));
  const tailOpacity = [0.46, 0.23, 0.09];
  let frame = null;
  let lastFrameMs;
  let animationSeconds = 0;

  function makePacket(track, index, fadeFrom = 0) {
    const group = document.createElementNS(namespace, 'g');
    group.setAttribute('class', `traffic-packet traffic-${track.flow}`);
    group.setAttribute('opacity', '0');
    const tail = tailOpacity.map(opacity => {
      const segment = document.createElementNS(namespace, 'polyline');
      segment.setAttribute('class', 'traffic-tail');
      segment.setAttribute('opacity', opacity);
      group.append(segment);
      return segment;
    });
    const halo = document.createElementNS(namespace, 'circle');
    const head = document.createElementNS(namespace, 'circle');
    group.append(halo, head);
    layer.append(group);
    const phase = ((index + 0.18 * Math.sin(index * 2.4 + track.index)) / BASE_PACKETS_PER_TRACK
      + 0.17 * track.index + 1) % 1;
    return { track, group, tail, halo, head, phase, fadeFrom };
  }

  const packets = tracks.flatMap(track => [
    ...Array.from({ length: BASE_PACKETS_PER_TRACK }, (_, index) => makePacket(track, index)),
    makePacket(track, 0.5, 0.36),
    makePacket(track, 1.5, 0.64),
  ]);

  function draw(timeMs) {
    const elapsed = lastFrameMs === undefined ? 0 : Math.min(0.05, (timeMs - lastFrameMs) / 1000);
    lastFrameMs = timeMs;
    animationSeconds += elapsed;

    for (const flow of Object.values(flows)) {
      const timeConstant = flow.target > flow.level ? ACCELERATION_SECONDS : DECELERATION_SECONDS;
      flow.level += (flow.target - flow.level) * (1 - Math.exp(-elapsed / timeConstant));
    }
    // Integrate speed into distance so a new sample cannot change the current phase.
    for (const track of tracks) {
      const speed = (26 + 44 * flows[track.flow].level) * track.pace;
      track.distance = (track.distance + speed * elapsed) % track.length;
    }

    for (const packet of packets) {
      const { track, group, tail, halo, head, phase, fadeFrom } = packet;
      const level = flows[track.flow].level;
      const visibility = Math.max(0, Math.min(1, (level - fadeFrom) / PACKET_FADE_RANGE));
      const pulse = (1 + Math.sin(animationSeconds * 3.1 + phase * 9 + track.index)) / 2;
      group.setAttribute('opacity', visibility * (0.36 + 0.50 * level) * (0.8 + 0.2 * pulse));
      if (visibility === 0) continue;

      const direction = track.flow === 'in' ? -1 : 1;
      const distance = (phase * track.length + track.distance) % track.length;
      const position = direction === 1 ? distance : track.length - distance;
      const point = track.path.getPointAtLength(position);
      for (const circle of [head, halo]) {
        circle.setAttribute('cx', point.x);
        circle.setAttribute('cy', point.y);
      }
      head.setAttribute('r', 0.9 + pulse * 0.55 + level * 0.25);
      halo.setAttribute('r', 2.1 + pulse * 1.1 + level * 0.5);
      halo.setAttribute('opacity', (0.14 + 0.26 * level) * pulse);
      const segmentLength = 3 + 3.5 * level;
      tail.forEach((segment, index) => {
        const from = position - direction * index * segmentLength;
        const points = [0, 0.5, 1].map(fraction => {
          const sample = track.path.getPointAtLength(from - direction * fraction * segmentLength);
          return `${sample.x},${sample.y}`;
        });
        segment.setAttribute('points', points.join(' '));
      });
    }
    frame = requestAnimationFrame(draw);
  }

  function syncPlayback() {
    if (reducedMotion.matches || document.hidden) {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      lastFrameMs = undefined;
      return;
    }
    if (frame === null) frame = requestAnimationFrame(draw);
  }

  reducedMotion.addEventListener('change', syncPlayback);
  document.addEventListener('visibilitychange', syncPlayback);
  syncPlayback();
  return (incoming, outgoing) => {
    flows.in.target = activityForRate(incoming);
    flows.out.target = activityForRate(outgoing);
  };
}
