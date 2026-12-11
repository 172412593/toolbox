/**
 * Renders a studio-lit 320x320 PNG cover thumbnail from a local `.glb` file
 * via an offscreen Three.js WebGLRenderer, returning null gracefully if WebGL fails.
 */
export async function renderGlbThumbnailDataUrl(
  localFilePath: string,
  yawOffsetDeg = 0,
  size = 320
): Promise<string | null> {
  if (!localFilePath) return null
  try {
    const [THREE, { GLTFLoader }] = await Promise.all([
      import('three'),
      import('three/examples/jsm/loaders/GLTFLoader.js')
    ])

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true
    })
    renderer.setPixelRatio(1)
    renderer.setSize(size, size, false)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.08

    const scene = new THREE.Scene()
    const hemi = new THREE.HemisphereLight(0xffffff, 0x3b3f54, 1.35)
    hemi.position.set(0, 4, 2)
    scene.add(hemi)

    const key = new THREE.DirectionalLight(0xfff6e5, 1.55)
    key.position.set(2.8, 3.8, 4.2)
    scene.add(key)

    const rim = new THREE.DirectionalLight(0xa5d8ff, 0.75)
    rim.position.set(-3.2, 2.2, -2.5)
    scene.add(rim)

    const mediaUrl = `toolbox-media://local?path=${encodeURIComponent(localFilePath)}`
    const loader = new GLTFLoader()
    const gltf = await new Promise<{ scene: InstanceType<typeof THREE.Group> }>((resolve, reject) => {
      loader.load(mediaUrl, resolve, undefined, reject)
    })

    const root = new THREE.Group()
    const model = gltf.scene
    root.add(model)

    const box = new THREE.Box3().setFromObject(model)
    const dims = new THREE.Vector3()
    const center = new THREE.Vector3()
    box.getSize(dims)
    box.getCenter(center)

    const maxDim = Math.max(dims.x, dims.y, dims.z, 0.001)
    const scale = 1.85 / maxDim
    model.scale.setScalar(scale)
    model.position.set(-center.x * scale, -center.y * scale, -center.z * scale)
    root.rotation.y = (Number(yawOffsetDeg) || 0) * (Math.PI / 180)
    scene.add(root)

    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100)
    camera.position.set(0, 0.12, 3.55)
    camera.lookAt(0, 0, 0)

    renderer.render(scene, camera)
    const dataUrl = renderer.domElement.toDataURL('image/png')

    // Cleanly dispose GPU resources
    model.traverse((obj) => {
      const mesh = obj as {
        geometry?: { dispose?: () => void }
        material?: { dispose?: () => void } | Array<{ dispose?: () => void }>
      }
      mesh.geometry?.dispose?.()
      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((m) => m?.dispose?.())
      } else {
        mesh.material?.dispose?.()
      }
    })
    renderer.dispose()

    return dataUrl && dataUrl.startsWith('data:image/png;base64,') ? dataUrl : null
  } catch {
    return null
  }
}
