import numpy as np
import gcoordinator as gc

LAYER=80
nozzle = 0.4
thickness = 0.2
a = 4
L = 40


def quarter_func(arg):
    rad = L * (np.cos(arg)**a + np.sin(arg)**a)**(-1/a)
    return rad


paths=[]
for height in range(LAYER):
    t = np.linspace(0, 2*np.pi, 200)
    rad = quarter_func(t)
    x = rad * np.cos(t)
    y = rad * np.sin(t)
    z = np.full_like(x, thickness * (height +1))
    wall = gc.Path(x, y, z)
    paths.append(wall)
    outer_wall = gc.Transform.offset(wall, 0.4)
    paths.append(outer_wall)
    
    if height<20:
        gyroid = gc.Infill.gyroid(wall, spacing=2)
        paths.append(gyroid)
    
gc.preview(paths)

