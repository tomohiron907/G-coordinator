import numpy as np
import gcoordinator as gc

LAYER =50

paths=[]
for height in range(LAYER):
    arg = np.linspace(0, np.pi*2,100)
    rad = 10
    x = rad*np.cos(arg)
    y = rad*np.sin(arg)
    z = np.full_like(arg, height*0.2+0.2)
    wall = gc.Path(x, y, z)
    outer_wall = gc.Transform.offset(wall, 0.4)
    paths.append(wall)
    paths.append(outer_wall)
    
    if height <2 :
        bottom = gc.Infill.line(wall, spacing=0.4, angle=np.pi/4 + np.pi/2*height,
                                print_speed=7, z_hop=True, retraction=True)   # mm/s
        paths.append(bottom)

gc.preview(paths)
