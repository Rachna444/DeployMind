/**
 * UniverseCanvas.tsx — Interactive 3D microservices map (light mode)
 *
 * Features:
 * - Gateway / Task Service / Worker Service as elegant 3D nodes
 * - Animated QuadraticBezier edges with flowing data particles
 * - Per-node floating HTML labels via Drei <Html>
 * - Blast-radius highlight mode (nodes turn red)
 * - Mouse-parallax camera
 * - Sparkles on selection
 */
import { useEffect, useRef, useMemo, useState } from 'react'
import { Canvas, useFrame } from '@react-three/fiber'
import { Float, Sparkles, OrbitControls, ContactShadows, Html, Environment, Lightformer } from '@react-three/drei'
import * as THREE from 'three'
import type { ServiceStatus } from '../lib/api'

export const SERVICE_NODES = [
  {
    id: 'gateway',
    label: 'Gateway',
    description: 'API Entry Point',
    port: 8000,
    position: [0, 0.4, 0] as [number, number, number],
    color: '#7c3aed',
    colorLight: '#ede9ff',
    size: 0.58,
    primary: true,
  },
  {
    id: 'task_service',
    label: 'Task Service',
    description: 'Task Lifecycle',
    port: 8001,
    position: [-3.0, -0.3, 0.8] as [number, number, number],
    color: '#2563eb',
    colorLight: '#dbeafe',
    size: 0.44,
    primary: false,
  },
  {
    id: 'worker_service',
    label: 'Worker Service',
    description: 'Task Execution',
    port: 8002,
    position: [3.0, -0.5, -0.5] as [number, number, number],
    color: '#059669',
    colorLight: '#d1fae5',
    size: 0.44,
    primary: false,
  },
]

export const EDGES = [
  { from: 'gateway', to: 'task_service', label: 'HTTP Proxy' },
  { from: 'task_service', to: 'worker_service', label: 'POST /process' },
]

// ─── Animated Bezier edge ──────────────────────────────────────────────────
function Edge({
  fromPos, toPos, color, highlighted, active,
}: {
  fromPos: [number, number, number]
  toPos: [number, number, number]
  color: string
  highlighted: boolean
  active: boolean
}) {
  const points = useMemo(() => {
    const s = new THREE.Vector3(...fromPos)
    const e = new THREE.Vector3(...toPos)
    const mid = new THREE.Vector3().lerpVectors(s, e, 0.5)
    mid.y += 0.9
    return new THREE.QuadraticBezierCurve3(s, mid, e).getPoints(80)
  }, [fromPos, toPos])

  const lineObj = useMemo(() => {
    const geo = new THREE.BufferGeometry().setFromPoints(points)
    const mat = new THREE.LineBasicMaterial({
      color: highlighted ? color : '#d4d2de',
      transparent: true,
      opacity: highlighted ? 0.85 : active ? 0.35 : 0.15,
    })
    return new THREE.Line(geo, mat)
  }, [points, highlighted, active, color])

  // Three animated particles along the edge
  const refs = [useRef<THREE.Mesh>(null!), useRef<THREE.Mesh>(null!), useRef<THREE.Mesh>(null!)]
  const progresses = useRef([0, 0.33, 0.66])

  useFrame((_, dt) => {
    refs.forEach((ref, i) => {
      progresses.current[i] = (progresses.current[i] + dt * 0.45) % 1
      const idx = Math.min(Math.floor(progresses.current[i] * points.length), points.length - 1)
      if (ref.current && points[idx]) ref.current.position.copy(points[idx])
    })
  })

  return (
    <group>
      <primitive object={lineObj} />
      {refs.map((ref, i) => (
        <mesh key={i} ref={ref}>
          <sphereGeometry args={[0.036, 8, 8]} />
          <meshStandardMaterial
            color={color}
            emissive={color}
            emissiveIntensity={highlighted ? 2.5 : 0.8}
            transparent
            opacity={active ? (highlighted ? 1 : 0.6) : 0.2}
          />
        </mesh>
      ))}
    </group>
  )
}

// ─── Service node ──────────────────────────────────────────────────────────
function Node({
  node, status, selected, blastAffected, onSelect,
}: {
  node: (typeof SERVICE_NODES)[0]
  status?: ServiceStatus
  selected: boolean
  blastAffected: boolean
  onSelect: (id: string) => void
}) {
  const mesh = useRef<THREE.Mesh>(null!)
  const ring = useRef<THREE.Mesh>(null!)
  const haloRef = useRef<THREE.Mesh>(null!)
  const [hovered, setHovered] = useState(false)
  const healthy = status?.healthy ?? false
  const active = blastAffected
  const accentColor = active ? '#dc2626' : node.color

  useFrame((s) => {
    const t = s.clock.getElapsedTime()
    if (mesh.current) {
      const target = selected ? 1.16 : hovered ? 1.09 : 1.0
      mesh.current.scale.lerp(new THREE.Vector3(target, target, target), 0.09)
      mesh.current.rotation.y += 0.007
    }
    if (ring.current) {
      ring.current.rotation.z = t * 0.6
      ring.current.rotation.x = t * 0.2
    }
    if (haloRef.current) {
      const pulse = 1 + Math.sin(t * 2.2) * 0.06
      haloRef.current.scale.setScalar(selected ? pulse : 1)
    }
  })

  return (
    <Float position={node.position} speed={1.1} floatIntensity={0.2} rotationIntensity={0.04}>
      <group
        onClick={() => onSelect(node.id)}
        onPointerEnter={() => { setHovered(true); document.body.style.cursor = 'pointer' }}
        onPointerLeave={() => { setHovered(false); document.body.style.cursor = '' }}
      >
        {/* Soft outer halo */}
        <mesh ref={haloRef}>
          <sphereGeometry args={[node.size * 2.4, 24, 24]} />
          <meshStandardMaterial
            color={accentColor}
            transparent
            opacity={selected ? 0.08 : hovered ? 0.04 : 0.025}
            depthWrite={false}
          />
        </mesh>

        {/* Main sphere */}
        <mesh ref={mesh} castShadow>
          <sphereGeometry args={[node.size, 56, 56]} />
          <meshStandardMaterial
            color={active ? '#fff0f0' : node.colorLight}
            roughness={0.08}
            metalness={0.06}
            envMapIntensity={0.9}
          />
        </mesh>

        {/* Inner core */}
        <mesh>
          <sphereGeometry args={[node.size * 0.36, 24, 24]} />
          <meshStandardMaterial color={accentColor} roughness={0.15} metalness={0.2} />
        </mesh>

        {/* Gateway orbital ring */}
        {node.primary && (
          <mesh ref={ring} rotation={[Math.PI / 2.5, 0, 0]}>
            <torusGeometry args={[node.size * 1.75, 0.014, 8, 80]} />
            <meshStandardMaterial
              color={node.color}
              roughness={0.15}
              transparent
              opacity={selected ? 1 : 0.55}
            />
          </mesh>
        )}

        {/* Health indicator */}
        <mesh position={[node.size * 0.78, node.size * 0.78, 0]}>
          <sphereGeometry args={[0.065, 10, 10]} />
          <meshStandardMaterial
            color={status === undefined ? '#c5c3d0' : healthy ? '#059669' : '#dc2626'}
            emissive={status === undefined ? '#c5c3d0' : healthy ? '#059669' : '#dc2626'}
            emissiveIntensity={1.8}
          />
        </mesh>

        {/* Sparkles on select/hover */}
        {(selected || hovered) && (
          <Sparkles count={18} scale={node.size * 5.5} size={2} speed={0.3} color={node.color} opacity={0.55} />
        )}

        {/* HTML label below node */}
        <Html
          position={[0, -(node.size + 0.42), 0]}
          center
          distanceFactor={8}
          style={{ pointerEvents: 'none', userSelect: 'none' }}
        >
          <div style={{
            textAlign: 'center',
            fontFamily: 'Inter, system-ui, sans-serif',
            transition: 'all 0.3s',
          }}>
            <div style={{
              fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap',
              letterSpacing: '-0.01em',
              color: selected ? accentColor : '#38364a',
              textShadow: selected ? `0 0 20px ${accentColor}44` : undefined,
            }}>
              {node.label}
            </div>
            <div style={{ fontSize: 9, color: '#9896a8', marginTop: 2, fontFamily: 'monospace' }}>
              :{node.port}
            </div>
          </div>
        </Html>
      </group>
    </Float>
  )
}

// ─── Full scene ────────────────────────────────────────────────────────────
function Scene({
  services, selectedId, onSelect, blastIds,
}: {
  services: ServiceStatus[]
  selectedId: string | null
  onSelect: (id: string) => void
  blastIds: string[]
}) {
  const statusMap = useMemo(() => {
    const m: Record<string, ServiceStatus> = {}
    services.forEach((s) => {
      const k = s.name === 'Gateway' ? 'gateway' : s.name === 'Task Service' ? 'task_service' : 'worker_service'
      m[k] = s
    })
    return m
  }, [services])

  const anyActive = services.some((s) => s.healthy)

  return (
    <>
      <color attach="background" args={['#f8f7f4']} />
      <ambientLight intensity={1.6} color="#fff9f5" />
      <directionalLight position={[7, 12, 7]} intensity={2.5} castShadow shadow-mapSize={[1024, 1024]} />
      <directionalLight position={[-5, 3, -5]} intensity={0.8} color="#c4b5fd" />
      <pointLight position={[0, 5, 2]} intensity={0.6} color="#dbeafe" />
      <Environment resolution={128}>
        <Lightformer intensity={2} rotation-x={Math.PI / 2} position={[0, 5, -4]} scale={[12, 3, 1]} color="#ffffff" />
        <Lightformer intensity={1.4} rotation-y={Math.PI / 2} position={[-6, 2, 0]} scale={[8, 4, 1]} color="#c4b5fd" />
        <Lightformer intensity={1.4} rotation-y={-Math.PI / 2} position={[6, 2, 0]} scale={[8, 4, 1]} color="#93c5fd" />
      </Environment>

      {EDGES.map((e) => {
        const fN = SERVICE_NODES.find((n) => n.id === e.from)!
        const tN = SERVICE_NODES.find((n) => n.id === e.to)!
        const hl = blastIds.includes(e.from) && blastIds.includes(e.to)
        return (
          <Edge
            key={e.from + e.to}
            fromPos={fN.position}
            toPos={tN.position}
            color={fN.color}
            highlighted={hl}
            active={anyActive}
          />
        )
      })}

      {SERVICE_NODES.map((node) => (
        <Node
          key={node.id}
          node={node}
          status={statusMap[node.id]}
          selected={selectedId === node.id}
          blastAffected={blastIds.includes(node.id)}
          onSelect={onSelect}
        />
      ))}

      <ContactShadows position={[0, -1.5, 0]} opacity={0.07} scale={14} blur={3.5} far={4} />

      <OrbitControls
        enablePan={false}
        minDistance={4.5}
        maxDistance={14}
        autoRotate
        autoRotateSpeed={0.45}
        dampingFactor={0.08}
        enableDamping
      />
    </>
  )
}

// ─── Export ────────────────────────────────────────────────────────────────
export interface UniverseCanvasProps {
  services: ServiceStatus[]
  selectedId: string | null
  onSelect: (id: string | null) => void
  blastIds?: string[]
}

export default function UniverseCanvas({ services, selectedId, onSelect, blastIds = [] }: UniverseCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [inViewport, setInViewport] = useState(true)

  useEffect(() => {
    const el = wrapRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const obs = new IntersectionObserver(
      ([entry]) => setInViewport(entry.isIntersecting),
      { threshold: 0.01 }
    )
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  return (
    <div ref={wrapRef} style={{ width: '100%', height: '100%' }}>
      <Canvas
        frameloop={inViewport ? 'always' : 'demand'}
        camera={{ position: [0, 1.2, 9], fov: 48 }}
        dpr={[1, 1.5]}
        gl={{ antialias: true, alpha: false, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.1 }}
        shadows
        style={{ width: '100%', height: '100%' }}
      >
        <Scene
          services={services}
          selectedId={selectedId}
          onSelect={(id) => onSelect(selectedId === id ? null : id)}
          blastIds={blastIds}
        />
      </Canvas>
    </div>
  )
}
