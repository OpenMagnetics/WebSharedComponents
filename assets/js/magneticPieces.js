/**
 * The pieces of a magnetic's solid (design-flow review 2026-12-22, ABT #3925): the engine gives one STL per part (core,
 * bobbin, turns, ...); this splits them into the bodies an engineer would hold: each half of the core, each turn. Pure
 * functions of the bytes and the magnetic, without three.js, so they can be checked without a browser.
 *
 * A turn is recognised by where MKF placed it. When the turns cannot be told apart that way (turns that share a place), the
 * answer says so and the winding is one piece; no copper is ever attributed by guessing.
 */

const MM = 1000;

/** The triangles of a binary STL: a Float32Array of 9 numbers each, in mm. */
export function stlTriangles(buffer) {
    const view = new DataView(buffer);
    const count = buffer.byteLength < 84 ? 0 : view.getUint32(80, true);
    if (buffer.byteLength !== 84 + count * 50) throw new Error(`Not a binary STL: ${buffer.byteLength} bytes for ${count} triangles`);
    const positions = new Float32Array(count * 9);
    for (let t = 0; t < count; t++) {
        for (let k = 0; k < 9; k++) positions[t * 9 + k] = view.getFloat32(84 + t * 50 + 12 + k * 4, true);
    }
    return positions;
}

/**
 * The bodies of a triangle soup, each a Float32Array like stlTriangles'. Triangles belong together across an edge exactly
 * two of them share; where two bodies touch, more share it, and the bodies stay apart.
 */
export function splitBodies(positions) {
    const triangles = positions.length / 9;
    if (triangles === 0) return [];
    const vertexIds = new Map();
    const corner = new Int32Array(triangles * 3);
    for (let v = 0; v < corner.length; v++) {
        const key = `${Math.round(positions[v * 3] * 1e4)},${Math.round(positions[v * 3 + 1] * 1e4)},${Math.round(positions[v * 3 + 2] * 1e4)}`;
        let id = vertexIds.get(key);
        if (id === undefined) { id = vertexIds.size; vertexIds.set(key, id); }
        corner[v] = id;
    }
    const parent = new Int32Array(triangles).map((_, i) => i);
    const find = (i) => {
        while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
        return i;
    };
    // Every edge as a sortable number, with its triangle: sorted, the triangles of one edge are neighbours.
    const vertices = vertexIds.size;
    const keys = new Float64Array(triangles * 3);
    for (let t = 0; t < triangles; t++) {
        for (let k = 0; k < 3; k++) {
            const a = corner[t * 3 + k];
            const b = corner[t * 3 + (k + 1) % 3];
            keys[t * 3 + k] = Math.min(a, b) * vertices + Math.max(a, b);
        }
    }
    const order = new Uint32Array(keys.length).map((_, i) => i).sort((i, j) => keys[i] - keys[j]);
    for (let i = 0; i < order.length;) {
        let j = i + 1;
        while (j < order.length && keys[order[j]] === keys[order[i]]) j++;
        if (j - i === 2) parent[find(Math.floor(order[i + 1] / 3))] = find(Math.floor(order[i] / 3));
        i = j;
    }
    const sizes = new Map();
    for (let t = 0; t < triangles; t++) { const root = find(t); sizes.set(root, (sizes.get(root) ?? 0) + 1); }
    const bodies = new Map([...sizes].map(([root, size]) => [root, { positions: new Float32Array(size * 9), used: 0 }]));
    for (let t = 0; t < triangles; t++) {
        const body = bodies.get(find(t));
        body.positions.set(positions.subarray(t * 9, t * 9 + 9), body.used);
        body.used += 9;
    }
    return [...bodies.values()].map((body) => body.positions);
}

/** The box of a body: { min: [x, y, z], max: [x, y, z] } in mm. */
export function boxOf(positions) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) {
        const axis = i % 3;
        if (positions[i] < min[axis]) min[axis] = positions[i];
        if (positions[i] > max[axis]) max[axis] = positions[i];
    }
    return { min, max };
}

export function joinBodies(bodies) {
    const joined = new Float32Array(bodies.reduce((size, body) => size + body.length, 0));
    let at = 0;
    for (const body of bodies) { joined.set(body, at); at += body.length; }
    return joined;
}

const middle = (box, axis) => (box.min[axis] + box.max[axis]) / 2;

/** The half a body of a two-piece set belongs to: 1 the top, -1 the bottom, 0 when it spans both. */
function halfOf(positions) {
    const box = boxOf(positions);
    const flat = 1e-3;
    if (box.max[1] - box.min[1] > flat) {
        if (box.min[1] >= -flat) return 1;
        if (box.max[1] <= flat) return -1;
        return Math.abs(middle(box, 1)) > (box.max[1] - box.min[1]) / 4 ? Math.sign(middle(box, 1)) : 0;
    }
    if (Math.abs(middle(box, 1)) > flat) return Math.sign(middle(box, 1));
    // A contact face lies on the middle plane: the top half's looks down, the bottom half's up.
    let up = 0;
    for (let i = 0; i < positions.length; i += 9) {
        const [ax, , az, bx, , bz, cx, , cz] = positions.subarray(i, i + 9);
        up += (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    }
    return -Math.sign(up);
}

/** The core's pieces: a two-piece set's top and bottom halves (every stack of each together), or the one body it is. */
export function corePieces(positions, coreType) {
    const twoPieces = String(coreType).toLowerCase().replace(/[^a-z]/g, '') === 'twopieceset';
    if (!twoPieces) return [{ side: null, positions }];
    const bodies = splitBodies(positions).map((body) => ({ body, side: halfOf(body) }));
    const halves = [1, -1].map((side) => [side, bodies.filter((b) => b.side === side)]);
    // A set whose halves are one body stays whole.
    if (halves.some(([, list]) => list.length === 0) || bodies.some((b) => b.side === 0)) return [{ side: null, positions }];
    return halves.map(([side, list]) => ({ side, positions: joinBodies(list.map(({ body }) => body)) }));
}

/**
 * How far a point of the horizontal plane is from the path of a turn that keeps `distance` (mm) from a wound column. The
 * engine bends the wire at a rectangular column's corner concentrically with it, never tighter than half a wire.
 */
function distanceToPath(x, z, column, distance, halfWire) {
    const dx = Math.abs(x - column.x);
    const dz = Math.abs(z - column.z);
    if (column.shape === 'round') return Math.abs(Math.hypot(dx, dz) - column.halfWidth - distance);
    // A slot is a column with corners as round as they go.
    const corner = column.shape === 'oblong' ? Math.min(column.halfWidth, column.halfDepth) : 0;
    const radius = Math.max(corner + distance, halfWire);
    const px = dx - (column.halfWidth + distance - radius);
    const pz = dz - (column.halfDepth + distance - radius);
    return Math.abs(Math.hypot(Math.max(0, px), Math.max(0, pz)) + Math.min(0, Math.max(px, pz)) - radius);
}

/**
 * The columns turns go around, in mm: the bobbin's (the core's column with the bobbin's wall on it) for the main one, and
 * the core's others with the same wall. A core wound without a bobbin has its own columns.
 */
function woundColumns(columns, bobbin) {
    const wall = (bobbin?.columnThickness ?? 0) * MM;
    return columns.map((column, index) => {
        const x = (column.coordinates?.[0] ?? 0) * MM;
        const z = (column.coordinates?.[2] ?? 0) * MM;
        if (index === 0 && bobbin?.columnWidth > 0 && bobbin?.columnDepth > 0) {
            return { x, z, halfWidth: bobbin.columnWidth * MM, halfDepth: bobbin.columnDepth * MM, shape: bobbin.columnShape };
        }
        return { x, z, halfWidth: column.width * MM / 2 + wall, halfDepth: column.depth * MM / 2 + wall, shape: column.shape };
    });
}

const isRound = (turn) => (turn.crossSectionalShape ?? 'round') === 'round';

/** How far a point of the plane is from the segment a to b. */
function distanceToSegment(x, y, a, b) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const along = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - a[0] - along * dx, y - a[1] - along * dy);
}

/**
 * Where each turn's copper is, as a function of a point of the solid: 1 on the surface of its wire, less inside, more
 * outside. A turn around a column keeps its height and its distance from the column all the way round; a turn of a
 * toroid runs from its inner to its outer point; MKF's x and y of a toroid are the solid's x and z, its axis the solid's y.
 */
function turnMeters(turnsDescription, wounds, toroidal) {
    return turnsDescription.map((turn, index) => {
        const [halfWidth, halfHeight] = (turn.dimensions ?? []).map((d) => d * MM / 2);
        if (!(halfWidth > 0) || !(halfHeight > 0)) throw new Error(`Turn ${index + 1} has no cross-section`);
        const [x, y] = turn.coordinates.map((c) => c * MM);
        const back = turn.additionalCoordinates?.[0]?.map((c) => c * MM) ?? null;
        if (toroidal) {
            if (back == null) throw new Error(`Turn ${index + 1} of the toroid has no outer position`);
            return { low: -Infinity, high: Infinity, meter: (px, py, pz) => distanceToSegment(px, pz, [x, y], back) / halfWidth };
        }
        // MKF gives a turn's other side when its column is not the main one: the column is midway.
        const centre = back == null ? 0 : (x + back[0]) / 2;
        const column = wounds.reduce((nearest, c) => (Math.abs(c.x - centre) < Math.abs(nearest.x - centre) ? c : nearest));
        const distance = Math.abs(x - column.x) - column.halfWidth;
        const round = isRound(turn);
        return {
            low: y - halfHeight * 1.2, high: y + halfHeight * 1.2,
            meter: (px, py, pz) => {
                const across = distanceToPath(px, pz, column, distance, halfWidth) / halfWidth;
                const up = Math.abs(py - y) / halfHeight;
                return round ? Math.hypot(across, up) : Math.max(across, up);
            },
        };
    });
}

// How much of the copper may lie off every wire (bends the engine draws rounder than the wire's path), or on two wires at
// once (turns that share a place), before the turns are said not to be told apart.
const OFF_EVERY_WIRE = 0.02;
const ON_TWO_WIRES = 0.05;

/**
 * The turns' solids by turn: { turns: [positions per turn] }, or { turns: null, offEveryWire, onTwoWires } (shares of the
 * triangles) when they cannot be told apart. Every triangle goes to the turn whose wire's surface it lies on, by where
 * MKF placed the turns; every turn must get some. `columns` are the core's (processedDescription), `bobbin` the bobbin's
 * processedDescription (null without one).
 */
export function turnPieces(positions, turnsDescription, { columns, bobbin, toroidal }) {
    const triangles = positions.length / 9;
    const meters = turnMeters(turnsDescription, woundColumns(columns, bobbin), toroidal);
    const owner = new Int32Array(triangles);
    const counts = new Int32Array(meters.length);
    let off = 0;
    let shared = 0;
    for (let t = 0; t < triangles; t++) {
        const at = t * 9;
        const x = (positions[at] + positions[at + 3] + positions[at + 6]) / 3;
        const y = (positions[at + 1] + positions[at + 4] + positions[at + 7]) / 3;
        const z = (positions[at + 2] + positions[at + 5] + positions[at + 8]) / 3;
        let best = Infinity;
        let second = Infinity;
        let turn = -1;
        for (let i = 0; i < meters.length; i++) {
            const { low, high, meter } = meters[i];
            if (y < low || y > high) continue;
            // On its own wire's surface a point reads 1; inside another wire that overlaps this one, less. Outside every
            // wire counts far more than inside, where only the ends of a turn's straight runs are.
            const reading = meter(x, y, z);
            const miss = reading > 1 ? (reading - 1) * 10 : 1 - reading;
            if (miss < best) { second = best; best = miss; turn = i; }
            else if (miss < second) second = miss;
        }
        if (turn < 0) return { turns: null, offEveryWire: 1, onTwoWires: 0 };
        if (best > 1) off++;
        else if (second - best < 0.005) shared++;
        owner[t] = turn;
        counts[turn]++;
    }
    const verdict = { offEveryWire: off / triangles, onTwoWires: shared / triangles };
    if (verdict.offEveryWire > OFF_EVERY_WIRE || verdict.onTwoWires > ON_TWO_WIRES || counts.some((count) => count === 0)) return { turns: null, ...verdict };
    const turns = Array.from(counts, (count) => new Float32Array(count * 9));
    const used = new Int32Array(meters.length);
    for (let t = 0; t < triangles; t++) {
        turns[owner[t]].set(positions.subarray(t * 9, t * 9 + 9), used[owner[t]]);
        used[owner[t]] += 9;
    }
    return { turns, ...verdict };
}
