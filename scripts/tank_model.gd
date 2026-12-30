## tank_model.gd — процедурная модель среднего танка для Godot 4.
##
## Все размеры — метры, считаются от констант ниже. Геометрия строится один раз в TankModel.build():
##   корпус (лофт по сечениям), башня (тело вращения с сужением к носу), башенка, два люка,
##   гладкий ствол с двухкамерным дульным тормозом, две выхлопные трубы, две плоские панели МТО,
##   плоские полки-крылья и ходовая: сплошная лента + 5 катков + направляющее/ведущее + 3 ролика.
##
## Пропорции (проверенные цифры из веб-прототипа, пересчитанные под новый корпус):
##   корпус 4.60 × 2.70, днище 0.45, палуба 1.35; катки r=0.26, колея 2.55, общая ширина 3.00;
##   башня ≤1.80 × ≤2.20, купол 0.50; ствол от пивота до среза 3.00.
extends RefCounted

# ─────────────────────────── корпус ───────────────────────────
const HULL_L := 4.60
const HULL_W := 2.70
const BELLY := 0.45          # днище над землёй
const DECK := 1.35           # верхняя палуба
const TUB_HALF := 1.05       # полуширина нижней «ванны» между гусеницами
const KNEE := 0.92           # высота, где вертикальный борт кончается
const SPON_HALF := 1.35      # полуширина по спонсону = HULL_W/2
const SPON_Y := 1.00
const DECK_HALF := 1.15      # кромка палубы (верхние борта скошены внутрь на 0.20)
const NOSE_Z := 2.30
const GLACIS_BOT_Z := 1.95   # низ верхнего лобового листа
const GLACIS_BOT_Y := 0.95
const GLACIS_TOP_Z := 1.45   # верх лобового листа = начало палубы
const TAIL_TOP_Z := 2.13     # верх кормовой плиты
const TAIL_BOT_Z := 2.30     # низ кормовой плиты (до днища)
const TAIL_BOT_Y := 0.58

# ─────────────────────────── ходовая ───────────────────────────
const GAUGE := 2.55          # колея по центрам гусениц
const BELT_W := 0.45         # ширина ленты
const BELT_T := 0.06         # толщина ленты
const GROUND_EPS := 0.01     # низ ленты над землёй
const ROAD_R := 0.26
const ROAD_COUNT := 5
const ROAD_PITCH := 0.58
const WHEEL_R := 0.30        # направляющее и ведущее
const END_RAISE := 0.10
const ROLLER_R := 0.10
const END_U := 2.095         # вынос осей направляющего/ведущего (габарит ленты ≈ 4.85 м)
const ROAD_Y := GROUND_EPS + BELT_T + ROAD_R                       # 0.33
const END_Y := ROAD_Y + END_RAISE                                  # 0.43
const BELT_MID_R_END := WHEEL_R + BELT_T * 0.5                     # 0.33
const BELT_MID_R_ROAD := ROAD_R + BELT_T * 0.5                     # 0.29
const ROLLER_Y := GROUND_EPS + BELT_T + WHEEL_R * 2.0 + BELT_T * 0.5 - 0.02
const TRACK_X := GAUGE * 0.5
const FENDER_Y := 0.87
const FENDER_T := 0.08
const LINK_PITCH := 0.44     # метров на один повтор рисунка ленты (2 трака)

# ─────────────────────────── башня и орудие ───────────────────────────
const TURRET_Z := 0.0
const TURRET_RX := 0.90      # полуширина купола = 1.80/2
const TURRET_RZ := 1.10      # полу длина купола = 2.20/2
const TURRET_H := 0.50
const RING_R := 0.880
const GUN_PIVOT_Y := 0.24
const GUN_PIVOT_Z := -1.02
const TUBE_Z0 := -0.26       # начало трубы (спрятано в маске)
const TUBE_Z1 := -2.62       # конец трубы
const BRAKE_Z0 := -2.62      # двухкамерный тормоз
const BRAKE_Z1 := -3.00
const MUZZLE_Z := -3.00      # срез: ровно 3.00 м от пивота
const BARREL_R0 := 0.155     # у казённика
const BARREL_R1 := 0.105     # у дула
const SIGHT_Y := 0.185       # кожух прицела на маске
const LENS_Z := -0.25        # плоскость линзы

const ARMOR := Color(0.278, 0.318, 0.208)
const ARMOR_DARK := Color(0.196, 0.224, 0.146)
const STEEL := Color(0.145, 0.152, 0.130)


# ═══════════════════════════ материалы ═══════════════════════════
static func mat_armor(color: Color, rough := 0.82, metal := 0.15) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.albedo_color = color
	m.roughness = rough
	m.metallic = metal
	return m


static func belt_material() -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.albedo_texture = belt_texture()
	m.texture_repeat = true
	m.texture_filter = BaseMaterial3D.TEXTURE_FILTER_LINEAR_WITH_MIPMAPS_ANISOTROPIC
	m.uv1_scale = Vector3(1.0, 1.0, 1.0)     # v выставляется ниже по длине конкретной ленты
	m.roughness = 0.68
	m.metallic = 0.28
	return m


## Рисунок ленты: два трака на период (0.44 м), тёмная база без светлых акцентов,
## направляющая полоса по центру. Крайние 8 px по ширине — тёмные: торцы ленты читаются как сталь.
static func belt_texture() -> ImageTexture:
	var w := 128
	var h := 64
	var img := Image.create(w, h, false, Image.FORMAT_RGB8)
	var base := Color(0.212, 0.222, 0.196)
	var base2 := Color(0.188, 0.198, 0.176)
	var seam := Color(0.062, 0.068, 0.056)
	var edge_lit := Color(0.300, 0.312, 0.276)
	var horn := Color(0.252, 0.262, 0.230)
	var horn_dark := Color(0.098, 0.104, 0.086)
	var side := Color(0.120, 0.128, 0.112)
	for y in h:
		var link := (y / 32) % 2
		for x in w:
			var c: Color = base if link == 0 else base2
			var ly := y % 32
			if ly < 4:
				c = seam
			elif ly < 6:
				c = edge_lit
			# направляющая полоса по центру ленты
			var dx: float = absf(float(x) - float(w) * 0.5)
			if dx < 9.0:
				c = horn
			elif dx < 12.0:
				c = horn_dark
			elif dx > 40.0 and dx < 46.0:
				c = c.darkened(0.12)
			if x < 8 or x > w - 9:
				c = side
			img.set_pixel(x, y, c)
	img.generate_mipmaps()
	return ImageTexture.create_from_image(img)


# ═══════════════════════════ низкоуровневые помощники ═══════════════════════════
static func _mesh(st: SurfaceTool, m: Material) -> ArrayMesh:
	var mesh: ArrayMesh = st.commit()
	mesh.surface_set_material(0, m)
	return mesh


static func _mi(mesh: Mesh, name_: String) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	mi.mesh = mesh
	mi.name = name_
	return mi


## Профиль можно задавать как Vector2(r, y) или как [r, y] — приводим к Vector2.
static func _v2(x) -> Vector2:
	if x is Vector2:
		return x
	return Vector2(float(x[0]), float(x[1]))


## Тело вращения по профилю [radius, position_along_axis].
## axis: 0 = X (колёса), 1 = Y (купол), 2 = Z (ствол). Нормали считаются по профилю — гранёные,
## как у катаной брони и литых катков; обход треугольников согласован с нормалями.
static func lathe(profile: Array, segs: int, axis: int, m: Material) -> ArrayMesh:
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	for i in range(profile.size() - 1):
		var p0 := _v2(profile[i])
		var p1 := _v2(profile[i + 1])
		if absf(p0.x) < 1e-6 and absf(p1.x) < 1e-6:
			continue
		var d: Vector2 = p1 - p0
		var n2 := Vector2(d.y, -d.x).normalized()
		for k in segs:
			var a0 := TAU * float(k) / float(segs)
			var a1 := TAU * float(k + 1) / float(segs)
			var v00 := _lathe_vert(p0, a0, axis)
			var v01 := _lathe_vert(p0, a1, axis)
			var v10 := _lathe_vert(p1, a0, axis)
			var v11 := _lathe_vert(p1, a1, axis)
			var n00 := _lathe_norm(n2, a0, axis)
			var n01 := _lathe_norm(n2, a1, axis)
			st.set_normal(n00); st.add_vertex(v00)
			st.set_normal(n00); st.add_vertex(v10)
			st.set_normal(n01); st.add_vertex(v11)
			st.set_normal(n00); st.add_vertex(v00)
			st.set_normal(n01); st.add_vertex(v11)
			st.set_normal(n01); st.add_vertex(v01)
	return _mesh(st, m)


static func _lathe_vert(p: Vector2, a: float, axis: int) -> Vector3:
	var r := p.x
	var c := cos(a) * r
	var s := sin(a) * r
	match axis:
		0: return Vector3(p.y, c, s)
		1: return Vector3(c, p.y, s)
		_: return Vector3(c, s, p.y)


static func _lathe_norm(n2: Vector2, a: float, axis: int) -> Vector3:
	var nr := n2.x
	var na := n2.y
	var c := cos(a) * nr
	var s := sin(a) * nr
	match axis:
		0: return Vector3(na, c, s).normalized()
		1: return Vector3(c, na, s).normalized()
		_: return Vector3(c, s, na).normalized()


# ═══════════════════════════ сборка ═══════════════════════════
static func build(hull: Node3D, tl: Node3D, tr: Node3D, turret: Node3D, gun: Node3D,
		barrel: Node3D, muzzle: Marker3D, sight: Marker3D) -> Dictionary:
	var m_hull := mat_armor(ARMOR)
	var m_dark := mat_armor(ARMOR_DARK, 0.86, 0.12)
	var m_steel := mat_armor(STEEL, 0.6, 0.45)
	var m_gun := mat_armor(Color(0.22, 0.25, 0.19), 0.62, 0.35)

	# ── корпус ──
	hull.add_child(_mi(_hull_mesh(m_hull), "HullBody"))
	var drv := _mi(_box(Vector3(0.56, 0.03, 0.46)), "DriverHatch")
	drv.material_override = m_dark
	var glacis_ang := atan2(DECK - GLACIS_BOT_Y, GLACIS_BOT_Z - GLACIS_TOP_Z)
	var hz := -(GLACIS_TOP_Z + 0.21)
	var hy: float = GLACIS_BOT_Y + (hz + GLACIS_BOT_Z) / (GLACIS_TOP_Z - GLACIS_BOT_Z) * (DECK - GLACIS_BOT_Y)
	var nz := -sin(glacis_ang)
	var ny := cos(glacis_ang)
	drv.position = Vector3(-0.55, hy + ny * 0.016, hz + nz * 0.016)
	drv.rotation.x = -glacis_ang
	hull.add_child(drv)

	# две плоские панели воздухозаборов МТО вровень с палубой
	for sx in [-1.0, 1.0]:
		var p := _mi(_box(Vector3(0.62, 0.02, 0.72)), "DeckIntake")
		p.material_override = m_dark
		p.position = Vector3(sx * 0.45, DECK - 0.008, 1.45)
		hull.add_child(p)

	# две выхлопные трубы: выходят из кормовой плиты по её нормали
	var tail_ang := atan2(TAIL_BOT_Z - TAIL_TOP_Z, DECK - TAIL_BOT_Y)     # наклон плиты
	for sx in [-1.0, 1.0]:
		var pipe := _mi(_cyl(0.07, 0.26, 12), "Exhaust")
		pipe.material_override = m_steel
		var y := 1.05
		var z: float = TAIL_TOP_Z + (DECK - y) / (DECK - TAIL_BOT_Y) * (TAIL_BOT_Z - TAIL_TOP_Z)
		var nrm := Vector2(cos(tail_ang), sin(tail_ang))     # нормаль плиты в (z, y)
		pipe.position = Vector3(sx * 0.60, y + nrm.y * 0.12, z + nrm.x * 0.12)
		pipe.rotation.x = PI * 0.5 - tail_ang
		hull.add_child(pipe)

	# опорное кольцо башни (эллипс под юбкой купола — щели нет)
	var ring := _mi(_cyl(RING_R, 0.04, 44), "TurretRing")
	ring.material_override = m_dark
	ring.position = Vector3(0, DECK + 0.02, TURRET_Z)
	ring.scale = Vector3(1, 1, TURRET_RZ / TURRET_RX)
	hull.add_child(ring)

	# ── башня ──
	turret.position = Vector3(0, DECK, TURRET_Z)
	turret.add_child(_mi(_turret_mesh(m_hull), "TurretBody"))
	var cup := _mi(lathe([[0.0, -0.04], [0.28, -0.04], [0.30, 0.0], [0.30, 0.03], [0.285, 0.07],
		[0.255, 0.105], [0.20, 0.13], [0.0, 0.14]], 28, 1, m_hull), "CupolaDome")
	cup.position = Vector3(-0.34, TURRET_H, 0.30)
	turret.add_child(cup)
	var lid := _mi(_cyl(0.20, 0.02, 24), "CupolaLid")
	lid.material_override = m_hull
	lid.position = Vector3(-0.34, TURRET_H + 0.145, 0.30)
	turret.add_child(lid)
	var hatch := _mi(_cyl(0.26, 0.06, 26), "LoaderHatch")
	hatch.material_override = m_hull
	hatch.position = Vector3(0.34, TURRET_H + 0.005, 0.34)
	turret.add_child(hatch)

	# ── орудие: пивот, маска, ствол, тормоз, Muzzle, Sight ──
	gun.position = Vector3(0, GUN_PIVOT_Y, GUN_PIVOT_Z)
	gun.add_child(_mi(lathe([[0.0, 0.26], [0.10, 0.26], [0.19, 0.19], [0.225, 0.10], [0.232, 0.0],
		[0.215, -0.09], [0.175, -0.16], [0.13, -0.20], [0.118, -0.22], [0.0, -0.22]], 24, 2, m_hull), "Mantlet"))
	barrel.add_child(_mi(lathe([[0.0, TUBE_Z0], [BARREL_R0, TUBE_Z0], [BARREL_R1, TUBE_Z1], [0.0, TUBE_Z1]],
		20, 2, m_gun), "BarrelTube"))
	barrel.add_child(_mi(lathe([
		[0.000, BRAKE_Z1], [0.150, BRAKE_Z1], [0.150, -2.96], [0.192, -2.92], [0.192, -2.82],
		[0.150, -2.80], [0.150, -2.74], [0.188, -2.72], [0.188, -2.64], [0.128, BRAKE_Z0],
		[0.000, BRAKE_Z0]], 24, 2, m_gun), "MuzzleBrake"))

	# прицел: кожух на маске + линза; Sight — на оси ствола в плоскости линзы
	var hood := _mi(_box(Vector3(0.20, 0.13, 0.26)), "SightHood")
	hood.material_override = mat_armor(Color(0.245, 0.275, 0.185), 0.7, 0.25)
	hood.position = Vector3(0, SIGHT_Y, -0.12)
	gun.add_child(hood)
	var lens := _mi(_cyl(0.05, 0.02, 16), "SightLens")
	lens.material_override = mat_armor(Color(0.03, 0.04, 0.04), 0.15, 0.5)
	lens.position = Vector3(0, SIGHT_Y, LENS_Z)
	lens.rotation.x = PI * 0.5
	gun.add_child(lens)
	muzzle.position = Vector3(0, 0, MUZZLE_Z)
	sight.position = Vector3(0, 0, LENS_Z)

	# ── полки-крылья: плоские, вровень с торцами гусениц; отдельный узел, чтобы не портить габарит корпуса ──
	var fenders := Node3D.new()
	fenders.name = "Fenders"
	hull.get_parent().add_child(fenders)
	var fender_in := TUB_HALF
	var fender_w := TRACK_X + BELT_W * 0.5 - fender_in
	for sx in [-1.0, 1.0]:
		var f := _mi(_box(Vector3(fender_w, FENDER_T, END_U * 2.0 + 0.5)), "Fender")
		f.material_override = m_hull
		f.position = Vector3(sx * (fender_in + fender_w * 0.5), FENDER_Y, 0.0)
		fenders.add_child(f)

	# ── ходовая ──
	var out := {}
	var belt_mats := []
	for side in [-1, 1]:
		var grp: Node3D = tl if side < 0 else tr
		grp.position = Vector3(side * TRACK_X, 0.0, 0.0)
		var bmat := belt_material()
		bmat.uv1_scale = Vector3(1.0, _belt_perimeter() / LINK_PITCH, 1.0)
		belt_mats.append(bmat)
		grp.add_child(_mi(_belt_mesh(bmat, side), "TrackBelt"))
		var wheels: Array = []
		for u in [1.16, 0.58, 0.0, -0.58, -1.16]:
			wheels.append(_add_wheel(grp, float(u), ROAD_Y, ROAD_R, 0.26, side))
		wheels.append(_add_wheel(grp, END_U, END_Y, WHEEL_R, 0.30, side))      # направляющее
		wheels.append(_add_wheel(grp, -END_U, END_Y, WHEEL_R, 0.32, side))     # ведущее
		for u in [-0.85, 0.0, 0.85]:
			wheels.append(_add_wheel(grp, float(u), ROLLER_Y, ROLLER_R, 0.24, side))
		if side < 0:
			out["wheels_left"] = wheels
		else:
			out["wheels_right"] = wheels
	out["belt_mats"] = belt_mats
	out["belt_len"] = _belt_perimeter()
	out["belt_scroll"] = [0.0, 0.0]
	return out


static func _add_wheel(parent: Node3D, u: float, y: float, r: float, w: float, side: int) -> Dictionary:
	var node := Node3D.new()
	node.position = Vector3(0.0, y, -u)
	parent.add_child(node)
	var mesh := _wheel_mesh(r, w, side)
	node.add_child(_mi(mesh, "Wheel"))
	return {"node": node, "r": r}


# ═══════════════════════════ корпус: лофт по сечениям ═══════════════════════════
static func _ring_points(r: Dictionary) -> Array:
	return [
		Vector3(r.wl, r.yb, r.z), Vector3(r.wl, r.yk, r.z), Vector3(r.ws, r.ys, r.z), Vector3(r.wt, r.yt, r.z),
		Vector3(-r.wt, r.yt, r.z), Vector3(-r.ws, r.ys, r.z), Vector3(-r.wl, r.yk, r.z), Vector3(-r.wl, r.yb, r.z),
	]


static func _hull_mesh(m: Material) -> ArrayMesh:
	var rings := [
		# нос: тонкая кромка, от неё идёт нижний лобовой лист
		{"z": -NOSE_Z, "wl": 0.86, "yb": BELLY, "yk": BELLY + 0.05, "ws": 0.90, "ys": BELLY + 0.07, "wt": 0.82, "yt": BELLY + 0.09},
		# низ верхнего лобового листа
		{"z": -GLACIS_BOT_Z, "wl": 1.02, "yb": BELLY, "yk": 0.90, "ws": 1.28, "ys": 0.95, "wt": 1.11, "yt": GLACIS_BOT_Y},
		# верх лобового листа = начало палубы
		{"z": -GLACIS_TOP_Z, "wl": TUB_HALF, "yb": BELLY, "yk": KNEE, "ws": SPON_HALF, "ys": SPON_Y, "wt": DECK_HALF, "yt": DECK},
		# палуба до кормы
		{"z": 1.55, "wl": TUB_HALF, "yb": BELLY, "yk": KNEE, "ws": SPON_HALF, "ys": SPON_Y, "wt": DECK_HALF, "yt": DECK},
		# верх кормовой плиты
		{"z": TAIL_TOP_Z, "wl": TUB_HALF, "yb": BELLY, "yk": KNEE, "ws": SPON_HALF - 0.02, "ys": SPON_Y, "wt": DECK_HALF - 0.02, "yt": DECK},
		# низ кормовой плиты — ДО ДНИЩА: замыкается вместе с торцом, щели нет
		{"z": TAIL_BOT_Z, "wl": 0.98, "yb": BELLY, "yk": BELLY + 0.05, "ws": 1.00, "ys": BELLY + 0.07, "wt": 0.94, "yt": TAIL_BOT_Y},
	]
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	for i in range(rings.size() - 1):
		var a: Array = _ring_points(rings[i])
		var b: Array = _ring_points(rings[i + 1])
		for k in a.size():
			var k2 := (k + 1) % a.size()
			st.add_vertex(a[k]); st.add_vertex(b[k]); st.add_vertex(b[k2])
			st.add_vertex(a[k]); st.add_vertex(b[k2]); st.add_vertex(a[k2])
	# торцы: веер от центра сечения; обход проверяется ниже по знаку объёма
	for e in [0, 1]:
		var ring: Dictionary = rings[0] if e == 0 else rings[rings.size() - 1]
		var pts: Array = _ring_points(ring)
		var c := Vector3.ZERO
		for p in pts:
			c += p
		c /= float(pts.size())
		for k in pts.size():
			var k2 := (k + 1) % pts.size()
			st.add_vertex(c); st.add_vertex(pts[k]); st.add_vertex(pts[k2])
	var arr := st.commit_to_arrays()
	if _signed_volume(arr[ArrayMesh.ARRAY_VERTEX]) < 0.0:
		st = _reverse(st)
	st.generate_normals()
	return _mesh(st, m)


static func _signed_volume(pos: PackedVector3Array) -> float:
	var vol := 0.0
	for i in range(0, pos.size() - 2, 3):
		vol += pos[i].dot(pos[i + 1].cross(pos[i + 2]))
	return vol


static func _reverse(st: SurfaceTool) -> SurfaceTool:
	var pos: PackedVector3Array = st.commit_to_arrays()[ArrayMesh.ARRAY_VERTEX]
	var st2 := SurfaceTool.new()
	st2.begin(Mesh.PRIMITIVE_TRIANGLES)
	for i in range(0, pos.size() - 2, 3):
		st2.add_vertex(pos[i]); st2.add_vertex(pos[i + 2]); st2.add_vertex(pos[i + 1])
	return st2


# ═══════════════════════════ башня ═══════════════════════════
static func _turret_mesh(m: Material) -> ArrayMesh:
	# база купола почти вертикальная: никаких нависающих «полок» и просвета под башней
	var profile := [
		Vector2(0.860, 0.00), Vector2(0.895, 0.06), Vector2(0.900, 0.10), Vector2(0.895, 0.16),
		Vector2(0.885, 0.22), Vector2(0.855, 0.29), Vector2(0.790, 0.36), Vector2(0.700, 0.42),
		Vector2(0.580, 0.47), Vector2(0.440, 0.50), Vector2(0.000, 0.50),
	]
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	var segs := 48
	var zscale := TURRET_RZ / TURRET_RX
	for i in range(profile.size() - 1):
		var p0: Vector2 = profile[i]
		var p1: Vector2 = profile[i + 1]
		var d: Vector2 = p1 - p0
		var n2 := Vector2(d.y, -d.x).normalized()
		for k in segs:
			var a0 := TAU * float(k) / float(segs)
			var a1 := TAU * float(k + 1) / float(segs)
			var v00 := _turret_vert(p0, a0, zscale)
			var v01 := _turret_vert(p0, a1, zscale)
			var v10 := _turret_vert(p1, a0, zscale)
			var v11 := _turret_vert(p1, a1, zscale)
			var n00 := _turret_norm(n2, a0, zscale)
			var n01 := _turret_norm(n2, a1, zscale)
			st.set_normal(n00); st.add_vertex(v00)
			st.set_normal(n00); st.add_vertex(v10)
			st.set_normal(n01); st.add_vertex(v11)
			st.set_normal(n00); st.add_vertex(v00)
			st.set_normal(n01); st.add_vertex(v11)
			st.set_normal(n01); st.add_vertex(v01)
	return _mesh(st, m)


static func _turret_vert(p: Vector2, a: float, zscale: float) -> Vector3:
	var x := cos(a) * p.x
	var z := sin(a) * p.x * zscale
	# сужение к носу: лобовая часть купола уже кормовой — силуэт сверху «каплей», а не эллипсом
	if z < 0.0:
		var t: float = minf(1.0, -z / TURRET_RZ)
		x *= 1.0 - 0.20 * pow(t, 1.4)
	return Vector3(x, p.y, z)


static func _turret_norm(n2: Vector2, a: float, zscale: float) -> Vector3:
	var c := cos(a)
	var s := sin(a)
	var x := c * n2.x
	var z := s * n2.x * zscale
	if z < 0.0:
		var t: float = clampf(-z / (TURRET_RZ * maxf(n2.x, 1e-6)), 0.0, 1.0)
		x *= 1.0 - 0.20 * pow(t, 1.4)
	return Vector3(x, n2.y, z).normalized()


# ═══════════════════════════ колёса ═══════════════════════════
## «Тарельчатое» колесо: обод + утопленный диск + ступица, одним телом вращения (lathe),
## без болтов и светлых акцентов.
static func _wheel_mesh(r: float, w: float, side: int) -> ArrayMesh:
	var hw := w * 0.5
	var prof := [
		Vector2(0.0, -hw), Vector2(r * 0.55, -hw), Vector2(r * 0.92, -hw * 0.86), Vector2(r, -hw * 0.6),
		Vector2(r, hw * 0.62), Vector2(r * 0.92, hw * 0.86), Vector2(r * 0.60, hw),
		Vector2(r * 0.60, hw * 0.34), Vector2(r * 0.34, hw * 0.12), Vector2(r * 0.32, hw * 0.55),
		Vector2(r * 0.24, hw * 0.66), Vector2(0.0, hw * 0.66),
	]
	# наружная сторона всегда смотрит наружу от танка
	if side < 0:
		var flipped: Array = []
		for i in range(prof.size() - 1, -1, -1):
			flipped.append(Vector2(prof[i].x, -prof[i].y))
		prof = flipped
	return lathe(prof, 26, 0, mat_armor(ARMOR_DARK, 0.75, 0.30))


# ═══════════════════════════ гусеничная лента ═══════════════════════════
## Замкнутый контур ленты — выпуклая оболочка окружностей (как в веб-прототипе).
static func _belt_circles() -> Array:
	return [
		{"u": END_U, "v": END_Y, "r": BELT_MID_R_END},
		{"u": -END_U, "v": END_Y, "r": BELT_MID_R_END},
		{"u": 1.16, "v": ROAD_Y, "r": BELT_MID_R_ROAD},
		{"u": -1.16, "v": ROAD_Y, "r": BELT_MID_R_ROAD},
	]


static func _belt_segments() -> Dictionary:
	var cs := _belt_circles()
	var n := cs.size()
	var tans: Array = []
	for i in n:
		var A: Dictionary = cs[i]
		var B: Dictionary = cs[(i + 1) % n]
		var du: float = B.u - A.u
		var dv: float = B.v - A.v
		var L: float = sqrt(du * du + dv * dv)
		var eu := du / L
		var ev := dv / L
		var c: float = (A.r - B.r) / L
		var s: float = sqrt(maxf(0.0, 1.0 - c * c))
		var nu: float = c * eu + s * ev
		var nv: float = c * ev - s * eu
		tans.append({"nu": nu, "nv": nv,
			"u0": A.u + A.r * nu, "v0": A.v + A.r * nv,
			"u1": B.u + B.r * nu, "v1": B.v + B.r * nv})
	var segs: Array = []
	var length := 0.0
	for i in n:
		var C: Dictionary = cs[i]
		var tin: Dictionary = tans[(i + n - 1) % n]
		var tout: Dictionary = tans[i]
		var a0 := atan2(tin.nv, tin.nu)
		var da := atan2(tout.nv, tout.nu) - a0
		da = fmod(da, TAU)
		if da < 0.0:
			da += TAU
		if da > TAU - 1e-6:
			da = 0.0
		segs.append({"arc": true, "cu": C.u, "cv": C.v, "r": C.r, "a0": a0, "da": da, "len": C.r * da, "start": length})
		length += C.r * da
		var lu: float = tout.u1 - tout.u0
		var lv: float = tout.v1 - tout.v0
		var ll: float = sqrt(lu * lu + lv * lv)
		segs.append({"arc": false, "u0": tout.u0, "v0": tout.v0, "tu": lu / ll, "tv": lv / ll, "len": ll, "start": length})
		length += ll
	return {"segs": segs, "length": length}


static func _belt_perimeter() -> float:
	return _belt_segments().length


static func _belt_at(segs: Array, length: float, s: float) -> Dictionary:
	var ss := fmod(s, length)
	if ss < 0.0:
		ss += length
	var seg: Dictionary = segs[segs.size() - 1]
	for i in segs.size():
		if ss < segs[i].start + segs[i].len:
			seg = segs[i]
			break
	var t: float = ss - seg.start
	if seg.arc:
		var a: float = seg.a0 + (t / seg.r if seg.r > 0.0 else 0.0)
		return {"u": seg.cu + seg.r * cos(a), "v": seg.cv + seg.r * sin(a), "tu": -sin(a), "tv": cos(a)}
	return {"u": seg.u0 + seg.tu * t, "v": seg.v0 + seg.tv * t, "tu": seg.tu, "tv": seg.tv}


static func _belt_mesh(m: Material, _side: int) -> ArrayMesh:
	var data := _belt_segments()
	var segs: Array = data.segs
	var length: float = data.length
	var step := 0.05
	var N := int(ceil(length / step))
	var hw := BELT_W * 0.5
	var ht := BELT_T * 0.5
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	var samples: Array = []
	for i in range(N + 1):
		var p := _belt_at(segs, length, float(i) / float(N) * length)
		samples.append({"u": p.u, "v": p.v, "nu": p.tv, "nv": -p.tu, "t": float(i) / float(N)})
	# surf 0 — наружная, 1 — внутренняя, 2/3 — торцы
	for surf in [0, 1, 2, 3]:
		for i in N:
			var s0: Dictionary = samples[i]
			var s1: Dictionary = samples[i + 1]
			var o0 := _belt_quad(s0, hw, ht, surf)
			var o1 := _belt_quad(s1, hw, ht, surf)
			var a: Vector3 = o0[0]
			var b: Vector3 = o0[1]
			var c: Vector3 = o1[1]
			var d: Vector3 = o1[0]
			var ua: Vector2 = o0[2]
			var ub: Vector2 = o0[3]
			var uc: Vector2 = o1[3]
			var ud: Vector2 = o1[2]
			if surf == 1:
				_tri_uv(st, a, c, b, ua, uc, ub)
				_tri_uv(st, a, d, c, ua, ud, uc)
			else:
				_tri_uv(st, a, b, c, ua, ub, uc)
				_tri_uv(st, a, c, d, ua, uc, ud)
	st.generate_normals()
	return _mesh(st, m)


## Возвращает [v0, v1, uv0, uv1] для одного сэмпла: две точки поперёк ленты и их UV.
static func _belt_quad(s: Dictionary, hw: float, ht: float, surf: int) -> Array:
	var off := ht if (surf == 0 or surf == 2) else -ht
	var u: float = s.u + s.nu * off
	var v: float = s.v + s.nv * off
	var z := -u
	var x0 := -hw if surf != 3 else hw
	var x1 := hw if surf == 0 or surf == 1 else hw
	if surf == 2:
		x0 = -hw
		x1 = -hw
	if surf == 3:
		x0 = hw
		x1 = hw
	if surf == 0 or surf == 1:
		return [Vector3(-hw, v, z), Vector3(hw, v, z), Vector2(0.0, s.t), Vector2(1.0, s.t)]
	return [Vector3(x0, s.v + s.nv * ht, -u), Vector3(x0, s.v - s.nv * ht, -u),
		Vector2(0.02, s.t), Vector2(0.24, s.t)]


static func _tri_uv(st: SurfaceTool, a: Vector3, b: Vector3, c: Vector3, ua: Vector2, ub: Vector2, uc: Vector2) -> void:
	st.set_uv(ua); st.add_vertex(a)
	st.set_uv(ub); st.add_vertex(b)
	st.set_uv(uc); st.add_vertex(c)


# ═══════════════════════════ простые примитивы ═══════════════════════════
static func _box(size: Vector3) -> Mesh:
	var box := BoxMesh.new()
	box.size = size
	return box


static func _cyl(radius: float, height: float, segs: int) -> Mesh:
	var c := CylinderMesh.new()
	c.top_radius = radius
	c.bottom_radius = radius
	c.height = height
	c.radial_segments = segs
	c.rings = 1
	return c
