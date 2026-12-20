import numpy as np
import  gcoordinator as gc

LAYER=50
N = 6 #polygon number


paths = []
for height in range(LAYER):
    arg = np.linspace(0, np.pi*2,N+1)
    rad = 25
    x = rad*np.cos(arg)
    y = rad*np.sin(arg)
    z = np.full_like(arg, height*0.2+0.2)
    wall = gc.Path(x, y, z)
    paths.append(wall)
    if height==0:
        bottom = gc.Infill.line(wall, spacing=0.4)
        paths.append(bottom)

gc.preview(paths)
