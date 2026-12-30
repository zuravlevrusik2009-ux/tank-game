extends Node3D
## polygon.gd — полигон: ровная земля 220×220 м с сеткой-разметкой, бетонные блоки-ориентиры,
## направленный свет и небо. Строится кодом, внешних ассетов нет.

const GROUND := 220.0        # метров
const CELL := 2.0            # шаг сетки, м
const TILE := 4.0            # метров на один повтор текстуры


func _ready() -> void:
	_ground()
	_blocks()
	_light()


func _ground() -> void:
	var body := StaticBody3D.new()
	body.name = "Ground"
	add_child(body)
	var shape := CollisionShape3D.new()
	var box := BoxShape3D.new()
	box.size = Vector3(GROUND, 1.0, GROUND)
	shape.shape = box
	shape.position = Vector3(0, -0.5, 0)
	body.add_child(shape)
	var mi := MeshInstance3D.new()
	mi.name = "GroundMesh"
	var plane := PlaneMesh.new()
	plane.size = Vector2(GROUND, GROUND)
	mi.mesh = plane
	var m := StandardMaterial3D.new()
	m.albedo_texture = grid_texture()
	m.texture_repeat = true
	m.uv1_scale = Vector3(GROUND / TILE, GROUND / TILE, 1.0)
	m.roughness = 0.95
	m.metallic = 0.0
	mi.material_override = m
	body.add_child(mi)


## Разметка: клетка 2 м, каждые 10 м — яркая линия; внутри тайла 4 м (две клетки).
func grid_texture() -> ImageTexture:
	var n := 256
	var img := Image.create(n, n, false, Image.FORMAT_RGB8)
	var base := Color(0.415, 0.435, 0.375)
	var line := Color(0.30, 0.32, 0.275)
	var strong := Color(0.72, 0.74, 0.66)
	for y in n:
		for x in n:
			var c := base
			var px := x % (n / 2)
			var py := y % (n / 2)
			if px < 3 or py < 3:
				c = line
			# крупная линия каждые 10 м: на тайл 4 м приходится 2.5 клетки → рисуем по краю тайла
			if x < 3 or y < 3:
				c = strong
			img.set_pixel(x, y, c)
	return ImageTexture.create_from_image(img)


func _blocks() -> void:
	# ориентиры: несколько бетонных блоков вокруг спавна (танк в центре, 0,0)
	var data := [
		{"p": Vector3(-14.0, 0, -9.0), "s": Vector3(9.0, 2.2, 1.2), "r": 0.0},
		{"p": Vector3(16.0, 0, -14.0), "s": Vector3(1.2, 2.6, 8.0), "r": 0.0},
		{"p": Vector3(12.0, 0, 12.0), "s": Vector3(6.0, 1.4, 6.0), "r": 0.35},
		{"p": Vector3(-18.0, 0, 14.0), "s": Vector3(1.0, 1.0, 14.0), "r": -0.15},
		{"p": Vector3(0.0, 0, -26.0), "s": Vector3(14.0, 1.8, 1.0), "r": 0.0},
		{"p": Vector3(-30.0, 0, -2.0), "s": Vector3(1.0, 1.2, 18.0), "r": 0.0},
	]
	var m := StandardMaterial3D.new()
	m.albedo_color = Color(0.62, 0.62, 0.58)
	m.roughness = 0.9
	for i in data.size():
		var d: Dictionary = data[i]
		var size: Vector3 = d.s
		var body := StaticBody3D.new()
		body.name = "Block%d" % i
		body.position = Vector3(d.p.x, size.y * 0.5, d.p.z)
		body.rotation.y = d.r
		add_child(body)
		var shape := CollisionShape3D.new()
		var box := BoxShape3D.new()
		box.size = size
		shape.shape = box
		body.add_child(shape)
		var mi := MeshInstance3D.new()
		var mesh := BoxMesh.new()
		mesh.size = size
		mi.mesh = mesh
		mi.material_override = m
		body.add_child(mi)


func _light() -> void:
	var sun := DirectionalLight3D.new()
	sun.name = "Sun"
	sun.rotation = Vector3(deg_to_rad(-38.0), deg_to_rad(38.0), 0.0)
	sun.light_color = Color(1.0, 0.97, 0.90)
	sun.light_energy = 1.30
	sun.shadow_enabled = true
	sun.directional_shadow_max_distance = 90.0
	add_child(sun)

	# мягкий заполняющий свет с противоположной стороны: затенённые борта не проваливаются в чёрный
	var fill := DirectionalLight3D.new()
	fill.name = "Fill"
	fill.rotation = Vector3(deg_to_rad(-22.0), deg_to_rad(-140.0), 0.0)
	fill.light_color = Color(0.80, 0.86, 1.0)
	fill.light_energy = 0.35
	fill.shadow_enabled = false
	add_child(fill)

	var we := WorldEnvironment.new()
	we.name = "WorldEnvironment"
	var env := Environment.new()
	env.background_mode = Environment.BG_SKY
	var sky := Sky.new()
	var sky_mat := ProceduralSkyMaterial.new()
	sky_mat.sky_top_color = Color(0.36, 0.5, 0.68)
	sky_mat.sky_horizon_color = Color(0.76, 0.79, 0.80)
	sky_mat.ground_horizon_color = Color(0.52, 0.52, 0.48)
	sky_mat.ground_bottom_color = Color(0.30, 0.31, 0.28)
	sky_mat.sun_angle_max = 12.0
	sky.sky_material = sky_mat
	env.sky = sky
	env.ambient_light_source = Environment.AMBIENT_SOURCE_SKY
	env.ambient_light_energy = 1.25
	env.tonemap_mode = Environment.TONE_MAPPER_FILMIC
	we.environment = env
	add_child(we)
