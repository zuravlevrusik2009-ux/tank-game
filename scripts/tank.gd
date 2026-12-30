extends CharacterBody3D

const TankModel = preload("res://scripts/tank_model.gd")
## tank.gd — логика танка: ход по курсу, разворот, скорость траков, башня за камерой, наведение пушки.
##
## Контракт рига (имена узлов не менять):
##   Tank (CharacterBody3D, этот скрипт)
##   ├─ Hull (Node3D)               корпус
##   ├─ TrackLeft / TrackRight      лента и колёса (стоят на земле, не наклоняются)
##   └─ Hull/Turret (Node3D)        вращение вокруг Y
##      └─ Gun (Node3D)             питч вокруг X
##         ├─ Barrel               ствол с дульным тормозом (сюда — откат, когда появится)
##         ├─ Muzzle (Marker3D)    срез ствола
##         └─ Sight (Marker3D)     точка прицела на оси ствола у линзы

# ── ход ──
@export var max_forward := 20.0            # м/с
@export var max_reverse := 8.0             # м/с
@export var accel := 6.0                   # м/с² (разгон)
@export var decel := 9.0                   # м/с² (торможение)
@export var turn_rate_idle := deg_to_rad(36.0)   # °/с на месте
@export var lateral_accel := 12.0          # ограничитель радиуса на ходу, м/с²
@export var turn_response := deg_to_rad(240.0)

# ── башня и орудие ──
@export var turret_rate := deg_to_rad(35.0)      # °/с
@export var gun_rate := deg_to_rad(20.0)         # °/с
@export var gun_min := deg_to_rad(-8.0)
@export var gun_max := deg_to_rad(18.0)

# ── состояние (нужно камере и отчёту) ──
var speed := 0.0
var yaw_rate := 0.0
var track_left_speed := 0.0
var track_right_speed := 0.0
var aim_yaw := 0.0        # мировой азимут прицеливания (ставит камера)
var aim_pitch := 0.0      # мировой питч прицеливания (ставит камера)
var turret_yaw := 0.0     # текущий угол башни относительно корпуса, рад
var gun_pitch := 0.0      # текущий угол пушки, рад

var model := {}

@onready var hull: Node3D = $Hull
@onready var turret: Node3D = $Hull/Turret
@onready var gun: Node3D = $Hull/Turret/Gun
@onready var barrel: Node3D = $Hull/Turret/Gun/Barrel
@onready var muzzle: Marker3D = $Hull/Turret/Gun/Muzzle
@onready var sight: Marker3D = $Hull/Turret/Gun/Sight
@onready var track_l: Node3D = $TrackLeft
@onready var track_r: Node3D = $TrackRight


func _ready() -> void:
	model = TankModel.build(hull, track_l, track_r, turret, gun, barrel, muzzle, sight)
	turret.rotation.y = turret_yaw
	gun.rotation.x = gun_pitch
	aim_yaw = rotation.y
	aim_pitch = 0.0


func _physics_process(delta: float) -> void:
	_drive(delta)
	_aim(delta)


# ─────────────────────────── езда ───────────────────────────
func _drive(delta: float) -> void:
	var throttle := Input.get_action_strength("move_forward") - Input.get_action_strength("move_back")
	var target := 0.0
	if throttle > 0.001:
		target = max_forward * throttle
	elif throttle < -0.001:
		target = max_reverse * throttle          # throttle отрицательный → назад
	var rate := accel if absf(target) > absf(speed) else decel
	speed = move_toward(speed, target, rate * delta)

	# разворот: на месте — полные 36 °/с, на ходу радиус растёт (ω = a_lat / v)
	var turn := Input.get_action_strength("turn_left") - Input.get_action_strength("turn_right")
	var target_yaw := 0.0
	if absf(turn) > 0.001:
		var limit := minf(turn_rate_idle, lateral_accel / maxf(absf(speed), 0.75))
		target_yaw = turn * limit
	yaw_rate = move_toward(yaw_rate, target_yaw, turn_response * delta)
	if absf(yaw_rate) > 0.00001:
		rotate_y(yaw_rate * delta)

	velocity = -global_transform.basis.z * speed
	if is_on_floor():
		velocity.y = 0.0
	else:
		velocity.y -= 20.0 * delta
	move_and_slide()

	# скорости траков: speed ± ω × колея/2 (на развороте на месте стороны идут в разные стороны)
	var half := TankModel.GAUGE * 0.5
	track_left_speed = speed - yaw_rate * half
	track_right_speed = speed + yaw_rate * half
	update_tracks(track_left_speed, track_right_speed, delta)


## Анимация ленты и колёс. Колёса крутятся на (своя скорость / свой радиус), лента — сдвигом UV.
func update_tracks(left_speed: float, right_speed: float, delta: float) -> void:
	if model.is_empty():
		return
	var belt_len: float = model.belt_len
	_apply_track(0, model.wheels_left, model.belt_mats[0], left_speed, delta, belt_len)
	_apply_track(1, model.wheels_right, model.belt_mats[1], right_speed, delta, belt_len)


func _apply_track(idx: int, wheels: Array, bmat: StandardMaterial3D, v: float, delta: float,
		belt_len: float) -> void:
	for w in wheels:
		var node: Node3D = w.node
		node.rotation.x -= v * delta / w.r
	# пройденный лентой путь (м, без сворачивания) → сдвиг UV на один период = LINK_PITCH
	var scroll: float = model.belt_scroll[idx] + v * delta
	model.belt_scroll[idx] = scroll
	var repeat: float = bmat.uv1_scale.y           # периодов текстуры по длине ленты
	bmat.uv1_offset = Vector3(0.0, fposmod(scroll * repeat / belt_len, 1.0), 0.0)


# ─────────────────────────── башня и наведение ───────────────────────────
func _aim(delta: float) -> void:
	var want := wrapf(aim_yaw - rotation.y, -PI, PI)
	turret_yaw = move_toward(turret_yaw, want, turret_rate * delta)
	turret.rotation.y = turret_yaw

	var want_pitch := clampf(aim_pitch, gun_min, gun_max)
	gun_pitch = move_toward(gun_pitch, want_pitch, gun_rate * delta)
	gun.rotation.x = gun_pitch


## Мировая точка среза ствола (для отчёта и будущих выстрелов).
func muzzle_global() -> Vector3:
	return muzzle.global_position
