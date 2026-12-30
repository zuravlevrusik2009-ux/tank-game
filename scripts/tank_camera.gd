extends Node3D
## tank_camera.gd — камера за танком: SpringArm3D (не проваливается под землю и в блоки)
## + орбита правой кнопкой мыши. Задаёт танку азимут и питч прицеливания.

@export var target_path: NodePath
@export var distance := 7.6
@export var pivot_height := 1.45
@export var start_pitch := deg_to_rad(-12.0)
@export var orbit_speed := 0.005      # рад на пиксель мыши
@export var aim_pitch_offset := deg_to_rad(8.0)   # нейтраль камеры → ствол около 0°
@export var pitch_min := deg_to_rad(-20.0)
@export var pitch_max := deg_to_rad(30.0)
@export var follow_speed := 12.0

var yaw := 0.0        # мировой азимут прицеливания
var pitch := 0.0      # мировой питч (положительный = вверх)

var _tank: Node3D
var _arm: SpringArm3D
var _cam: Camera3D


func _ready() -> void:
	_tank = get_node_or_null(target_path) as Node3D
	if _tank == null:
		_tank = get_parent().get_node_or_null("Tank") as Node3D
	_arm = SpringArm3D.new()
	_arm.name = "SpringArm3D"
	_arm.spring_length = distance
	_arm.margin = 0.35
	_arm.collision_mask = 1                      # мир (земля и блоки)
	var sphere := SphereShape3D.new()
	sphere.radius = 0.35
	_arm.shape = sphere
	add_child(_arm)
	_cam = Camera3D.new()
	_cam.name = "Camera3D"
	_cam.fov = 60.0
	_cam.near = 0.1
	_cam.far = 900.0
	_arm.add_child(_cam)
	_cam.current = true
	if _tank:
		global_position = _tank.global_position + Vector3(0, pivot_height, 0)
		yaw = _tank.rotation.y
		pitch = start_pitch


func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventMouseMotion and Input.is_action_pressed("aim_orbit"):
		var mm := event as InputEventMouseMotion
		yaw -= mm.relative.x * orbit_speed
		pitch = clampf(pitch - mm.relative.y * orbit_speed, pitch_min, pitch_max)


func _process(delta: float) -> void:
	# камера не крутится вместе с танком: азимут держится мировым, башня догоняет его
	if _tank:
		var want := _tank.global_position + Vector3(0, pivot_height, 0)
		global_position = global_position.lerp(want, clampf(follow_speed * delta, 0.0, 1.0))
		_tank.set("aim_yaw", yaw)
		_tank.set("aim_pitch", pitch + aim_pitch_offset)
	rotation = Vector3(0, yaw, 0)
	_arm.rotation.x = pitch


## Программный поворот камеры (используется отчётом и тестами).
func set_orbit(yaw_rad: float, pitch_rad: float) -> void:
	yaw = yaw_rad
	pitch = clampf(pitch_rad, pitch_min, pitch_max)
