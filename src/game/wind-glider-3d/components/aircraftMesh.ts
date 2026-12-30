import * as THREE from 'three';

export interface AircraftStyleOptions {
  variant?: 'day-prop' | 'night-interceptor';
  bodyHex?: number;
  accentHex?: number;
  cockpitHex?: number;
  trailHex?: number;
}

export interface AircraftRig {
  root: THREE.Group;
  propeller: THREE.Mesh;
  leftWingTipTrail: THREE.Mesh;
  rightWingTipTrail: THREE.Mesh;
  boostFlame: THREE.Mesh;
  dispose: () => void;
}

export function createAircraftRig(): AircraftRig {
  const root = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };

  const hullMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      metalness: 0.45,
      roughness: 0.28,
    }),
  );
  const accentMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      metalness: 0.3,
      roughness: 0.45,
    }),
  );
  const canopyMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x38bdf8,
      metalness: 0.1,
      roughness: 0.1,
      transmission: 0.45,
      transparent: true,
      opacity: 0.85,
    }),
  );
  const metalMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      metalness: 0.8,
      roughness: 0.25,
    }),
  );

  // Fuselagem (nariz apontando para -Z)
  const noseGeo = trackGeo(new THREE.ConeGeometry(0.95, 2.2, 12));
  noseGeo.rotateX(-Math.PI / 2);
  const nose = new THREE.Mesh(noseGeo, accentMat);
  nose.position.set(0, 0, -2.9);
  root.add(nose);

  const fuselageGeo = trackGeo(new THREE.CylinderGeometry(0.95, 1.12, 4.4, 12));
  fuselageGeo.rotateX(Math.PI / 2);
  const fuselage = new THREE.Mesh(fuselageGeo, hullMat);
  fuselage.position.set(0, 0, 0.2);
  root.add(fuselage);

  const tailConeGeo = trackGeo(new THREE.ConeGeometry(1.12, 2.2, 12));
  tailConeGeo.rotateX(Math.PI / 2);
  const tailCone = new THREE.Mesh(tailConeGeo, hullMat);
  tailCone.position.set(0, 0, 3.5);
  root.add(tailCone);

  // Cockpit
  const canopyGeo = trackGeo(new THREE.CapsuleGeometry(0.58, 1.25, 6, 12));
  canopyGeo.rotateX(Math.PI / 2);
  const canopy = new THREE.Mesh(canopyGeo, canopyMat);
  canopy.position.set(0, 0.68, -0.45);
  canopy.scale.set(0.92, 1, 0.72);
  root.add(canopy);

  // Asas principais com leve diedro
  const wingGeo = trackGeo(new THREE.BoxGeometry(8.8, 0.2, 1.75));
  const wing = new THREE.Mesh(wingGeo, hullMat);
  wing.position.set(0, 0.08, -0.25);
  root.add(wing);

  const stripeGeo = trackGeo(new THREE.BoxGeometry(8.85, 0.22, 0.42));
  const stripe = new THREE.Mesh(stripeGeo, accentMat);
  stripe.position.set(0, 0.08, -0.85);
  root.add(stripe);

  // Estabilizadores traseiros
  const hStabGeo = trackGeo(new THREE.BoxGeometry(3.4, 0.14, 0.95));
  const hStab = new THREE.Mesh(hStabGeo, hullMat);
  hStab.position.set(0, 0.25, 3.35);
  root.add(hStab);

  const vStabGeo = trackGeo(new THREE.BoxGeometry(0.16, 1.85, 1.25));
  const vStab = new THREE.Mesh(vStabGeo, accentMat);
  vStab.position.set(0, 0.95, 3.35);
  root.add(vStab);

  // Hélice
  const spinnerGeo = trackGeo(new THREE.ConeGeometry(0.28, 0.65, 10));
  spinnerGeo.rotateX(-Math.PI / 2);
  const spinner = new THREE.Mesh(spinnerGeo, metalMat);
  spinner.position.set(0, 0, -4.15);
  root.add(spinner);

  const propGeo = trackGeo(new THREE.BoxGeometry(2.9, 0.14, 0.06));
  const propMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xf8fafc,
      transparent: true,
      opacity: 0.72,
    }),
  );
  const propeller = new THREE.Mesh(propGeo, propMat);
  propeller.position.set(0, 0, -4.05);
  root.add(propeller);

  // Luzes de navegação nas pontas das asas
  const navGeo = trackGeo(new THREE.SphereGeometry(0.16, 8, 8));
  const redLight = new THREE.Mesh(
    navGeo,
    trackMat(new THREE.MeshBasicMaterial({ color: 0xef4444 })),
  );
  redLight.position.set(-4.42, 0.1, -0.25);
  const greenLight = new THREE.Mesh(
    navGeo,
    trackMat(new THREE.MeshBasicMaterial({ color: 0x22c55e })),
  );
  greenLight.position.set(4.42, 0.1, -0.25);
  root.add(redLight, greenLight);

  // Fitas/rastros curtos nas pontas das asas
  const trailGeo = trackGeo(new THREE.CylinderGeometry(0.06, 0.16, 2.8, 6));
  trailGeo.rotateX(Math.PI / 2);
  const trailMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
    }),
  );
  const leftWingTipTrail = new THREE.Mesh(trailGeo, trailMat);
  leftWingTipTrail.position.set(-4.4, 0.08, 1.45);
  const rightWingTipTrail = new THREE.Mesh(trailGeo, trailMat);
  rightWingTipTrail.position.set(4.4, 0.08, 1.45);
  root.add(leftWingTipTrail, rightWingTipTrail);

  // Chama/efeito de boost na traseira
  const flameGeo = trackGeo(new THREE.ConeGeometry(0.52, 2.4, 10));
  flameGeo.rotateX(Math.PI / 2);
  const flameMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    }),
  );
  const boostFlame = new THREE.Mesh(flameGeo, flameMat);
  boostFlame.position.set(0, 0, 5.2);
  root.add(boostFlame);

  return {
    root,
    propeller,
    leftWingTipTrail,
    rightWingTipTrail,
    boostFlame,
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}
