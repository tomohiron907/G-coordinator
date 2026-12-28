import numpy as np
import gcoordinator as gc

nozzle = 0.4
thickness = 0.2
LAYER = 2

paths=[]
for height in range(LAYER):
    x = np.array([100,-100,-100,100,100], dtype = float)
    y = np.array([100,100,-100,-100,100], dtype = float)
    z = np.full_like(x, (height+1)*thickness)
    wall = gc.Path(x, y, z)
    infill = gc.Infill.line(wall, spacing=0.4)
    paths.append(wall)
    paths.append(infill)
    
gc.preview(paths)