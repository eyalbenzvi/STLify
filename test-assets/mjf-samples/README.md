# MJF sample parts

Ten third-party STL files for exercising the planned MJF modules
(`docs/MJF-PLAN.md`). They were chosen for variety, not for being good MJF
parts: several are deliberately awkward.

Checked so far: each file parses as STL and its bounding box was measured.
Nothing else about them has been verified.

| File | Format | Triangles | Bounding box (file units) | Why it is here |
|---|---|---|---|---|
| `trimesh_featuretype.stl` | binary | 3,476 | 5.0 × 2.5 × 1.38 | Machined part with pockets and holes. Modelled in inches: unit detection |
| `trimesh_idler_riser.stl` | binary | 1,572 | 2.66 × 2.95 × 0.62 | Small bracket, inches |
| `trimesh_plate_holes.stl` | binary | 1,252 | 203.2 × 304.8 × 12.7 | Large flat plate: warp risk, thick section, needs rotating to fit the chamber |
| `trimesh_adis16480_housing.stl` | ASCII | 7,436 | 0.04 × 0.01 × 0.05 | Sensor housing modelled in metres: unit detection, ASCII parser path |
| `trimesh_tray_bottom.stl` | ASCII | 4,520 | 355.6 × 3.17 × 355.6 | Large thin sheet: fits the chamber only standing up, strong warp risk |
| `trimesh_busted_broken_mesh.stl` | binary | 3,878 | 10.7 × 11.4 × 9.6 | Named "busted" upstream, but loads closed and clean after welding: a small-part case |
| `trimesh_multibody.stl` | ASCII | 32 | 0.64 × 1.09 × 0.34 | Two bodies with inconsistent winding: the repair pipeline |
| `nasa_mars2020_wheel.stl` | binary | 45,328 | 5.0 × 5.0 × 2.94 | Thin spokes and treads, inches |
| `nasa_mars2020_sample_tube.stl` | binary | 42,416 | 0.91 × 0.97 × 5.6 | Hollow tube: trapped powder and drain checks, inches |
| `nasa_fablab_artifact.stl` | binary | 5,890 | 179.6 × 179.6 × 36.9 | Manufacturing test artifact with many feature types |

## Sources and licences

- `trimesh_*`: the `models/` directory of
  [mikedh/trimesh](https://github.com/mikedh/trimesh), MIT licence
  (`LICENSE-trimesh.md`). File names were prefixed and lower-cased; contents
  are unchanged.
- `nasa_*`: the `3D Printing/` directory of
  [nasa/NASA-3D-Resources](https://github.com/nasa/NASA-3D-Resources), which
  describes its assets as "free and without copyright" subject to NASA's usage
  guidelines. File names were changed; contents are unchanged.
