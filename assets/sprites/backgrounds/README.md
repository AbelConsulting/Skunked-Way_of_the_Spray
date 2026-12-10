# Background Assets

## Environment Backgrounds

### Level Backgrounds
- forest_bg.png (parallax layers)
- city_bg.png
- mountains_bg.png
- cave_bg.png

### Platform Tiles
- `tiles/ground_tile.svg`, `ground2_tile.svg`, `ground3_tile.svg`
- `tiles/platform_tile.svg`, `platform2_tile.svg` through `platform6_tile.svg`
- `tiles/wall_tile.svg`

## Specifications
- Backgrounds are generally 1920x1080; the seamless forest panorama is 1664x1080.
- Tiles are repeating 64x64 SVG textures; existing level and editor tile names
  select the corresponding ground, platform, or wall artwork.
- Background format: PNG

## Attack Effects

These transparent PNGs are loaded as complete, static images (not animation
strips) and shown while the corresponding attack is in progress:

- `attack_slash.png`: normal player attack
- `attack_strike.png`: player Shadow Strike
- `attack_enemy.png`: regular enemy attack
- `attack_boss.png`: boss attack

Artwork faces right and is mirrored for left-facing attacks. Each image is
scaled to the current attack hitbox; Shadow Strike does not use the larger
swept collision region for rendering. Collision geometry and damage timing
are unchanged. `SHOW_HITBOXES` hides the artwork so the debug boxes remain clear.
Effects follow the game's `PIXEL_SNAP` setting and are precached for offline play.
Failed effect loads are logged once at load time and omitted from rendering,
rather than replaced with opaque placeholder boxes.
