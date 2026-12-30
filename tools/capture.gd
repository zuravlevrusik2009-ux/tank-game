extends Node
## capture.gd — служебный прогон для отчёта: кадры приёмки + замеры габаритов, езды и наведения.
## Запуск: godot --path . res://tools/capture.tscn
## Пишет PNG-кадры и out/metrics.json внутрь проекта.

const OUT := "res://out/"

var main: Node3D
var tank: CharacterBody3D
var cam: Camera3D
var cam_holder: Node3D
var turret: Node3D
var gun: Node3D
var data := {}


func _ready() -> void:
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(OUT))
	data["shots"] = []
	data["gun"] = {}
	main = load("res://scenes/main.tscn").instantiate()
	add_child(main)
	tank = main.get_node("Tank")
	cam_holder = main.get_node("TankCamera")
	turret = tank.get_node("Hull/Turret")
	gun = tank.get_node("Hull/Turret/Gun")
	await _frames(10)

	# кадр 0: вид из игры (SpringArm3D за танком)
	await _shot("00_game_view")

	# дальше свободная камера для кадров приёмки; физику танка на время кадров замораживаем,
	# чтобы башня и пушка стояли ровно так, как задано (иначе _aim тянет их к камере)
	tank.set_physics_process(false)
	cam = Camera3D.new()
	cam.near = 0.05
	cam.far = 900.0
	add_child(cam)
	cam.current = true
	await _frames(4)

	turret.rotation.y = 0.0
	gun.rotation.x = 0.0
	await _frames(2)
	await _pose("01_front34", Vector3(5.2, 2.40, -6.6), Vector3(0, 1.02, 0), 40.0)
	await _pose("02_side", Vector3(7.2, 1.75, 0.10), Vector3(0, 1.00, 0), 40.0)
	await _pose("03_rear34", Vector3(4.6, 2.30, 6.2), Vector3(0, 1.02, 0), 40.0)
	await _pose("04_rear", Vector3(0.30, 1.70, 5.7), Vector3(0, 1.05, 0), 40.0)
	await _pose_top("05_top", 9.9)
	await _pose("06_front_low", Vector3(3.2, 0.90, -6.4), Vector3(0, 1.05, 0), 40.0)

	# ствол вниз на −8°: сначала башня 0°, потом 45° — зазор над палубой без пересечений
	gun.rotation.x = deg_to_rad(-8.0)
	await _frames(2)
	data["gun"]["clearance_mm_turret0"] = _barrel_clearance()
	turret.rotation.y = deg_to_rad(45.0)
	await _frames(2)
	data["gun"]["clearance_mm_turret45"] = _barrel_clearance()
	await _pose("07_turret45_gun-8", Vector3(-7.6, 3.05, -7.2), Vector3(0, 1.10, 0), 40.0)
	await _pose("08_turret45_low", Vector3(-10.2, 1.65, -3.4), Vector3(0.2, 1.15, -0.4), 40.0)
	turret.rotation.y = 0.0
	gun.rotation.x = 0.0
	await _frames(2)

	_gauge()
	tank.set_physics_process(true)
	await _wait_phys(5)
	await _drive_tests()
	await _aim_tests()
	await _measure_fps()

	var f := FileAccess.open(OUT + "metrics.json", FileAccess.WRITE)
	f.store_string(JSON.stringify(data, "  "))
	f.close()
	print("CAPTURE DONE")
	get_tree().quit()


# ═══════════════════════════ кадры ═══════════════════════════
func _shot(name_: String) -> void:
	await RenderingServer.frame_post_draw
	var img := get_viewport().get_texture().get_image()
	img.save_png(OUT + name_ + ".png")
	data.shots.append(name_)


func _pose(name_: String, pos: Vector3, target: Vector3, fov: float) -> void:
	cam.fov = fov
	cam.global_position = pos
	cam.look_at(target, Vector3.UP)
	await _frames(4)
	await _shot(name_)
	print("shot ", name_, " t=", Time.get_ticks_msec())


func _pose_top(name_: String, height: float) -> void:
	cam.fov = 38.0
	cam.global_position = Vector3(0.0, height, 0.0)
	cam.look_at(Vector3(0.0, 0.0, 0.0), Vector3(0.0, 0.0, -1.0))
	await _frames(4)
	await _shot(name_)
	print("shot ", name_, " t=", Time.get_ticks_msec())


func _frames(n: int) -> void:
	for i in n:
		await get_tree().process_frame


# ═══════════════════════════ замеры геометрии ═══════════════════════════
func _mesh_count(n: Node) -> int:
	var c := 1 if n is MeshInstance3D else 0
	for ch in n.get_children():
		c += _mesh_count(ch)
	return c


func _collect(n: Node) -> Array:
	var out: Array = []
	if n is MeshInstance3D:
		out.append(n)
	for ch in n.get_children():
		out.append_array(_collect(ch))
	return out


func _aabb_world(n: Node3D) -> AABB:
	var out := AABB()
	var first := true
	for mi in _collect(n):
		var box: AABB = mi.global_transform * mi.mesh.get_aabb()
		out = box if first else out.merge(box)
		first = false
	return out


func _aabb_local(n: Node3D, root: Node3D) -> AABB:
	var inv := root.global_transform.affine_inverse()
	var out := AABB()
	var first := true
	for mi in _collect(n):
		var box: AABB = (inv * mi.global_transform) * mi.mesh.get_aabb()
		out = box if first else out.merge(box)
		first = false
	return out


func _gauge() -> void:
	var hull: Node3D = tank.get_node("Hull")
	var tl: Node3D = tank.get_node("TrackLeft")
	var tr: Node3D = tank.get_node("TrackRight")
	var barrel: Node3D = tank.get_node("Hull/Turret/Gun/Barrel")
	var muzzle: Node3D = tank.get_node("Hull/Turret/Gun/Muzzle")
	var sight: Node3D = tank.get_node("Hull/Turret/Gun/Sight")

	var hull_a := _aabb_local(hull.get_node("HullBody"), hull)
	var trk := _aabb_world(tl.get_node("TrackBelt")).merge(_aabb_world(tr.get_node("TrackBelt")))
	var dome := _aabb_local(turret.get_node("TurretBody"), hull)
	var cup := _aabb_local(turret.get_node("CupolaDome"), hull)
	var whole := _aabb_world(tank)
	var braked := _aabb_local(barrel, gun)
	var lens := _aabb_local(gun.get_node("SightLens"), gun)
	var muzzle_local := gun.to_local(muzzle.global_position)
	var sight_local := gun.to_local(sight.global_position)

	data["sizes"] = {
		"hull_len": hull_a.size.z,
		"hull_width": hull_a.size.x,
		"hull_belly": hull_a.position.y,
		"deck_y": hull_a.end.y,
		"track_total_width": trk.size.x,
		"track_len": trk.size.z,
		"turret_width": dome.size.x,
		"turret_len": dome.size.z,
		"turret_h": dome.size.y,
		"turret_roof_y": dome.end.y,
		"cupola_top_y": cup.end.y,
		"whole_len": whole.size.z,
		"whole_width": whole.size.x,
		"whole_height": whole.end.y,
		"meshes": _mesh_count(tank),
		"belt_len": tank.get("model").belt_len,
	}
	data["gun"]["pivot_to_muzzle"] = absf(muzzle_local.z)
	data["gun"]["muzzle_to_cut"] = absf(muzzle_local.z - braked.position.z)
	data["gun"]["sight_local"] = [sight_local.x, sight_local.y, sight_local.z]
	data["gun"]["sight_to_lens"] = Vector2(sight_local.y - lens.get_center().y,
		sight_local.z - lens.get_center().z).length()
	data["gun"]["lens_local_z"] = lens.get_center().z
	data["gun"]["brake_front_z"] = braked.position.z


## Зазор между нижней поверхностью ствола и палубой там, где ствол проходит над корпусом.
## Палуба: |x| ≤ 1.15, z ∈ [−1.45, +2.13] на высоте 1.35.
func _barrel_clearance() -> float:
	var best := 999.0
	var d := 0.0
	while d < 3.2:
		var p := gun.to_global(Vector3(0.0, 0.0, -(0.26 + d)))
		var r := lerpf(0.155, 0.105, clampf(d / 2.36, 0.0, 1.0))
		if d > 2.36:
			r = 0.192
		var y_low := p.y - r
		if absf(p.x) <= 1.15 and p.z >= -1.45 and p.z <= 2.13:
			best = minf(best, y_low - 1.35)
		d += 0.01
	return best * 1000.0


# ═══════════════════════════ езда ═══════════════════════════
func _wait_phys(n: int) -> void:
	var f0 := Engine.get_physics_frames()
	while Engine.get_physics_frames() - f0 < n:
		await get_tree().physics_frame


func _drive_tests() -> void:
	# свободный участок полигона, чтобы не врезаться в ориентир
	tank.global_position = Vector3(60.0, 0.05, 60.0)
	tank.rotation.y = 0.0
	tank.set("speed", 0.0)
	await _wait_phys(10)

	var curve: Array = []
	Input.action_press("move_forward")
	var f0 := Engine.get_physics_frames()
	while Engine.get_physics_frames() - f0 < 300:
		await get_tree().physics_frame
		var n := Engine.get_physics_frames() - f0
		if n % 30 == 0:
			curve.append([snappedf(float(n) / 60.0, 0.01), snappedf(tank.get("speed"), 0.01)])
	var v_max: float = tank.get("speed")
	var travelled: float = absf(tank.global_position.z - 60.0)
	Input.action_release("move_forward")

	var f1 := Engine.get_physics_frames()
	var stop_time := -1.0
	while Engine.get_physics_frames() - f1 < 240:
		await get_tree().physics_frame
		if absf(tank.get("speed")) < 0.02:
			stop_time = float(Engine.get_physics_frames() - f1) / 60.0
			break

	# ── разворот на месте: 150 физ. кадров = 2.5 с ──
	var heading0: float = tank.rotation.y
	var before := _track_state()
	var samples: Array = []
	var pivot_left := 0.0
	var pivot_right := 0.0
	var pivot_yaw := 0.0
	Input.action_press("turn_left")
	var f2 := Engine.get_physics_frames()
	while Engine.get_physics_frames() - f2 < 150:
		await get_tree().physics_frame
		var n := Engine.get_physics_frames() - f2
		pivot_left = tank.get("track_left_speed")
		pivot_right = tank.get("track_right_speed")
		pivot_yaw = tank.get("yaw_rate")
		if n % 30 == 0:
			samples.append([snappedf(float(n) / 60.0, 0.01),
				snappedf(rad_to_deg(wrapf(tank.rotation.y - heading0, -PI, PI)), 0.1)])
	var heading: float = rad_to_deg(wrapf(tank.rotation.y - heading0, -PI, PI))
	var after := _track_state()
	Input.action_release("turn_left")
	await _wait_phys(60)

	# ── разворот на ходу: радиус растёт со скоростью ──
	Input.action_press("move_forward")
	await _wait_phys(240)
	var v_cruise: float = tank.get("speed")
	Input.action_press("turn_left")
	await _wait_phys(120)
	var yaw_moving: float = tank.get("yaw_rate")
	var v_moving: float = tank.get("speed")
	Input.action_release("turn_left")
	Input.action_release("move_forward")
	await _wait_phys(150)

	data["drive"] = {
		"curve": curve,
		"v_max": snappedf(v_max, 0.01),
		"dist_5s": snappedf(travelled, 0.01),
		"stop_time": snappedf(stop_time, 0.01),
		"pivot": {
			"heading_deg_2_5s": snappedf(heading, 0.1),
			"samples": samples,
			"left_speed": snappedf(pivot_left, 0.01),
			"right_speed": snappedf(pivot_right, 0.01),
			"yaw_rate_deg_s": snappedf(rad_to_deg(pivot_yaw), 0.1),
			"wheel_left_drot": snappedf(after.wheel_l - before.wheel_l, 0.001),
			"wheel_right_drot": snappedf(after.wheel_r - before.wheel_r, 0.001),
			"belt_left_travel_m": snappedf(after.scroll_l - before.scroll_l, 0.01),
			"belt_right_travel_m": snappedf(after.scroll_r - before.scroll_r, 0.01),
		},
		"turn_on_move": {
			"v": snappedf(v_moving, 0.01),
			"yaw_deg_s": snappedf(rad_to_deg(yaw_moving), 0.1),
			"radius_m": snappedf(absf(v_moving / maxf(yaw_moving, 0.0001)), 0.1),
			"v_after_4s": snappedf(v_cruise, 0.01),
		},
	}


func _track_state() -> Dictionary:
	var model: Dictionary = tank.get("model")
	return {
		"wheel_l": model.wheels_left[0].node.rotation.x,
		"wheel_r": model.wheels_right[0].node.rotation.x,
		"scroll_l": model.belt_scroll[0],
		"scroll_r": model.belt_scroll[1],
	}


# ═══════════════════════════ наведение ═══════════════════════════
func _aim_tests() -> void:
	# камера каждый кадр перезаписывает aim_yaw/aim_pitch — на время теста её останавливаем
	cam_holder.set_process(false)
	tank.set("aim_yaw", tank.rotation.y + deg_to_rad(120.0))
	var prev: float = turret.rotation.y
	var max_rate := 0.0
	var t_reach := -1.0
	var start_yaw: float = prev
	var f0 := Engine.get_physics_frames()
	while Engine.get_physics_frames() - f0 < 360:
		await get_tree().physics_frame
		var cur: float = turret.rotation.y
		max_rate = maxf(max_rate, absf(cur - prev) * 60.0)
		prev = cur
		var t := float(Engine.get_physics_frames() - f0) / 60.0
		if t_reach < 0.0 and absf(rad_to_deg(cur - start_yaw)) >= 119.0:
			t_reach = t

	# пушка: команда −30° → клип −8°; команда +30° → клип +18°
	tank.set("aim_pitch", deg_to_rad(-30.0))
	await _wait_phys(120)
	var pitch_lo := rad_to_deg(gun.rotation.x)
	var down_rate := 0.0
	tank.set("aim_pitch", deg_to_rad(30.0))
	var p0 := rad_to_deg(gun.rotation.x)
	var f1 := Engine.get_physics_frames()
	await _wait_phys(30)
	down_rate = (rad_to_deg(gun.rotation.x) - p0) / 0.5
	await _wait_phys(150)
	var pitch_hi := rad_to_deg(gun.rotation.x)
	data["aim"] = {
		"turret_rate_deg_s": snappedf(rad_to_deg(max_rate), 0.5),
		"turret_time_to_120s": snappedf(t_reach, 0.01),
		"gun_pitch_min_deg": snappedf(pitch_lo, 0.1),
		"gun_pitch_max_deg": snappedf(pitch_hi, 0.1),
		"gun_rate_deg_s": snappedf(down_rate, 0.1),
	}
	tank.set("aim_pitch", 0.0)
	await _wait_phys(90)
	cam_holder.set_process(true)


# ═══════════════════════════ FPS ═══════════════════════════
func _measure_fps() -> void:
	cam.current = false
	var gc: Camera3D = cam_holder.get_node("SpringArm3D").get_node("Camera3D")
	gc.current = true
	var a := await _fps(150)
	get_viewport().msaa_3d = Viewport.MSAA_DISABLED
	var b := await _fps(150)
	data["fps"] = {"msaa2": a, "msaa_off": b,
		"renderer": RenderingServer.get_current_rendering_method(),
		"gpu": RenderingServer.get_video_adapter_name(),
		"size": [get_viewport().get_visible_rect().size.x, get_viewport().get_visible_rect().size.y],
		"meshes": data.sizes.meshes}


func _fps(n: int) -> float:
	var t0 := Time.get_ticks_usec()
	for i in n:
		await get_tree().process_frame
	var dt := float(Time.get_ticks_usec() - t0) / 1000000.0
	return snappedf(float(n) / maxf(dt, 0.0001), 0.1)
