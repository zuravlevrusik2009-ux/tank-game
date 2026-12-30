extends Node
## bench.gd — headless-замер стоимости логики: физика (танк + башня) и idle-цикл без растеризации.

func _ready() -> void:
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path("res://out/"))
	var main: Node3D = load("res://scenes/main.tscn").instantiate()
	add_child(main)
	var tank: CharacterBody3D = main.get_node("Tank")
	await get_tree().process_frame
	Input.action_press("move_forward")
	Input.action_press("turn_left")
	var f0 := Engine.get_physics_frames()
	var t0 := Time.get_ticks_usec()
	var phys_sum := 0.0
	var phys_n := 0
	while Engine.get_physics_frames() - f0 < 600:
		await get_tree().physics_frame
		phys_sum += Performance.get_monitor(Performance.TIME_PHYSICS_PROCESS)
		phys_n += 1
	var phys_dt := float(Time.get_ticks_usec() - t0) / 1000000.0
	var f1 := Engine.get_physics_frames()
	var t1 := Time.get_ticks_usec()
	for i in 600:
		await get_tree().process_frame
	var idle_dt := float(Time.get_ticks_usec() - t1) / 1000000.0
	var d := {
		"physics_steps": f1 - f0,
		"physics_seconds": snappedf(phys_dt, 0.001),
		"physics_ms_per_step": snappedf(phys_sum / maxf(float(phys_n), 1.0) * 1000.0, 0.01),
		"idle_frames_per_s": snappedf(600.0 / maxf(idle_dt, 0.000001), 0.1),
		"speed": snappedf(tank.get("speed"), 0.01),
		"renderer": RenderingServer.get_current_rendering_method(),
	}
	var f := FileAccess.open("res://out/bench.json", FileAccess.WRITE)
	f.store_string(JSON.stringify(d, "  "))
	f.close()
	print("BENCH ", JSON.stringify(d))
	get_tree().quit()
