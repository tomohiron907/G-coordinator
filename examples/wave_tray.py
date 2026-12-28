import numpy as np
import gcoordinator as gc

# Layers are 1 mm apart (layer_height=1): use a nozzle wide enough for them.

LAYER=60
base_rad = 80


paths=[]
for height in range(LAYER):
    arg = np.linspace(0, np.pi*2,403)
    amp = 2
    z = np.maximum(np.linspace(height*1, (height+1)*1, 403), 1)   # the first round is flat
    rad = base_rad
    rad += 7*np.sin((z/LAYER)*np.pi)
    x = rad*np.cos(arg )
    y = rad*np.sin(arg )
    circle = gc.Path(x, y, z, layer_height=1)
    
    
    rad+=amp*np.sin(arg*100.5+np.pi*height)
    x = rad*np.cos(arg )
    y = rad*np.sin(arg )
    wave_wall = gc.Path(x, y, z, layer_height=1)
    paths.append(wave_wall)
    
    if height<2:
        inner_wall = gc.Transform.offset(circle, -2)
        paths.append(inner_wall)
        bottom = gc.Infill.line(inner_wall, spacing=2, angle = np.pi/4 + np.pi/2*height, layer_height=1)
        paths.append(bottom)
        


gc.preview(paths)
