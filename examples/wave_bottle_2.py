import numpy as np
import gcoordinator as gc

# Layers are 1 mm apart (layer_height=1): use a nozzle wide enough for them.

LAYER=90
base_rad = 35


paths=[]
for height in range(LAYER):
    arg = np.linspace(0, np.pi*2,143)
    amp = 3
    z = np.maximum(np.linspace(height*1, (height+1)*1, 143), 1)   # the first round is flat
    rad = base_rad+amp*np.sin(arg*35.5+height*np.pi)
    x = rad*np.cos(arg )+7*np.sin(z/LAYER*2*np.pi*3.2)
    y = rad*np.sin(arg )
    wave_wall = gc.Path(x, y, z, layer_height=1)
    paths.append(wave_wall)

    if height <2:
        arg = np.linspace(0, np.pi*2,401)
        rad = base_rad-3
        z = np.full_like(arg, height*1+1)
        x = rad*np.cos(arg )+7*np.sin(z/LAYER*2*np.pi*3.2)
        y = rad*np.sin(arg )
        inner_wall = gc.Path(x, y, z, layer_height=1)
        paths.append(inner_wall)
        
        bottom = gc.Infill.line(inner_wall,spacing=1, angle = np.pi/4 + np.pi/2 * height, layer_height=1)
        paths.append(bottom)


gc.preview(paths)

