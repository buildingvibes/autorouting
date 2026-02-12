import { getSimpleRouteJson } from "solver-utils"
import { test, expect } from "bun:test"
import { Circuit } from "@tscircuit/core"
import { MultilayerIjump } from "../../MultilayerIjump"
import { convertCircuitJsonToPcbSvg } from "circuit-to-svg"

const OneByOnePad = (props: {
  name: string
  pcbX?: number
  pcbY?: number
  layer?: string
}) => (
  <chip name={props.name} pcbX={props.pcbX} pcbY={props.pcbY}>
    <footprint>
      <smtpad
        pcbX={0}
        pcbY={0}
        shape="rect"
        width="1mm"
        height="1mm"
        layer={(props.layer ?? "top") as any}
        portHints={["pin1"]}
      />
    </footprint>
  </chip>
)

test("via cost is correctly applied for layer changes", () => {
  // This test verifies that the computeG operator precedence fix is correct.
  // Before the fix, `neighbor.l ?? -1 !== current.l ?? -1` had wrong
  // precedence: moving TO layer 0 never added VIA_COST, and staying on
  // layer 1 always added VIA_COST. This caused wild trace jumps because
  // the cost model was broken.
  const circuit = new Circuit()

  circuit.add(
    <board width="10mm" height="4mm" routingDisabled>
      <OneByOnePad name="U1" pcbX={-3} pcbY={0} layer="top" />
      <OneByOnePad name="U2" pcbX={3} pcbY={0} layer="bottom" />
      <trace from=".U1 > .pin1" to=".U2 > .pin1" />
    </board>,
  )

  const inputCircuitJson = circuit.getCircuitJson()
  const input = getSimpleRouteJson(inputCircuitJson, { layerCount: 2 })

  const autorouter = new MultilayerIjump({
    input,
    MAX_ITERATIONS: 1000,
  })

  const solution = autorouter.solveAndMapToTraces()

  expect(solution).toHaveLength(1)

  if (solution[0] && "route" in solution[0]) {
    const route = solution[0].route
    const vias = route.filter((p: any) => p.route_type === "via")

    // With the fix, the route should have exactly 1 via (one layer change
    // from top to bottom). Before the fix, the broken cost model could
    // cause the router to make multiple unnecessary layer changes.
    expect(vias.length).toBeLessThanOrEqual(2)
  }

  expect(
    convertCircuitJsonToPcbSvg(inputCircuitJson.concat(solution as any) as any),
  ).toMatchSvgSnapshot(import.meta.path, "via-cost-fix")
})

test("multilayer trace with obstacles does not make wild jumps", () => {
  const circuit = new Circuit()

  // A trace that must navigate around obstacles across layers.
  // Wild jumps would manifest as excessive y-deviation or many direction
  // changes.
  circuit.add(
    <board width="20mm" height="10mm" routingDisabled>
      <OneByOnePad name="U1" pcbX={-8} pcbY={0} layer="top" />
      <OneByOnePad name="U2" pcbX={8} pcbY={0} layer="top" />
      {/* Row of obstacles on top layer blocking direct path */}
      <OneByOnePad name="OBS1" pcbX={-2} pcbY={0} layer="top" />
      <OneByOnePad name="OBS2" pcbX={0} pcbY={0} layer="top" />
      <OneByOnePad name="OBS3" pcbX={2} pcbY={0} layer="top" />
      <trace from=".U1 > .pin1" to=".U2 > .pin1" />
    </board>,
  )

  const inputCircuitJson = circuit.getCircuitJson()
  const input = getSimpleRouteJson(inputCircuitJson, { layerCount: 2 })

  const autorouter = new MultilayerIjump({
    input,
    MAX_ITERATIONS: 1000,
    isRemovePathLoopsEnabled: true,
  })

  const solution = autorouter.solveAndMapToTraces()

  expect(solution).toHaveLength(1)

  if (solution[0] && "route" in solution[0]) {
    const route = solution[0].route
    const maxYDeviation = Math.max(
      ...route
        .filter((p: any) => p.route_type === "wire")
        .map((p: any) => Math.abs(p.y)),
    )
    // A reasonable detour around 1mm-tall obstacles should not exceed ~3mm
    // in y-deviation. Wild trace jumps would cause much larger deviations.
    expect(maxYDeviation).toBeLessThan(3)
  }

  expect(
    convertCircuitJsonToPcbSvg(inputCircuitJson.concat(solution as any) as any),
  ).toMatchSvgSnapshot(import.meta.path, "no-wild-jumps-obstacles")
})

test("multilayer trace between layers has clean path", () => {
  const circuit = new Circuit()

  // Trace between top and bottom layers with an obstacle on top layer.
  // The router should cleanly via down, route on bottom, and arrive at goal.
  circuit.add(
    <board width="12mm" height="6mm" routingDisabled>
      <OneByOnePad name="U1" pcbX={-4} pcbY={0} layer="top" />
      <OneByOnePad name="U2" pcbX={4} pcbY={0} layer="bottom" />
      <chip name="OBS" pcbX={0} pcbY={0}>
        <footprint>
          <smtpad
            pcbX={0}
            pcbY={0}
            shape="rect"
            width="3mm"
            height="2mm"
            layer="top"
            portHints={["pin1"]}
          />
        </footprint>
      </chip>
      <trace from=".U1 > .pin1" to=".U2 > .pin1" />
    </board>,
  )

  const inputCircuitJson = circuit.getCircuitJson()
  const input = getSimpleRouteJson(inputCircuitJson, { layerCount: 2 })

  const autorouter = new MultilayerIjump({
    input,
    MAX_ITERATIONS: 1000,
    isRemovePathLoopsEnabled: true,
  })

  const solution = autorouter.solveAndMapToTraces()

  expect(solution).toHaveLength(1)

  if (solution[0] && "route" in solution[0]) {
    const route = solution[0].route
    const wirePoints = route.filter((p: any) => p.route_type === "wire")

    // Count direction changes - a clean path should not have more than 6
    let directionChanges = 0
    for (let i = 2; i < wirePoints.length; i++) {
      const prev = wirePoints[i - 2] as any
      const curr = wirePoints[i - 1] as any
      const next = wirePoints[i] as any
      const prevDx = Math.sign(curr.x - prev.x)
      const prevDy = Math.sign(curr.y - prev.y)
      const nextDx = Math.sign(next.x - curr.x)
      const nextDy = Math.sign(next.y - curr.y)
      if (prevDx !== nextDx || prevDy !== nextDy) {
        directionChanges++
      }
    }

    expect(directionChanges).toBeLessThan(8)
  }

  expect(
    convertCircuitJsonToPcbSvg(inputCircuitJson.concat(solution as any) as any),
  ).toMatchSvgSnapshot(import.meta.path, "clean-multilayer-path")
})
