extends SceneTree

const SAMPLE_PATH := "res://assets/gamesparker/ui/regular_07.png"


func _initialize() -> void:
	var arguments := OS.get_cmdline_user_args()
	if arguments.size() != 4:
		printerr("Expected a validation mode, PNG hash, width and height.")
		quit(1)
		return
	var expected_size := Vector2i(int(arguments[2]), int(arguments[3]))
	var valid := false
	match arguments[0]:
		"draft":
			var draft := Image.new()
			valid = draft.load("res://draft.png") == OK and draft.get_size() == expected_size
			valid = valid and FileAccess.get_sha256("res://draft.png") == arguments[1]
		"scene":
			valid = scene_uses_texture(arguments[1], expected_size)
	if valid:
		print("GAMESPARKER_PNG_VERIFIED")
	else:
		printerr("PNG did not match the expected file or scene texture.")
	quit(0 if valid else 1)


func scene_uses_texture(expected_sha256: String, expected_size: Vector2i) -> bool:
	var scene := load("res://preview.tscn") as PackedScene
	if scene == null:
		return false
	var preview := scene.instantiate()
	var sprite := preview.get_node_or_null("Sample") as Sprite2D
	var valid := (
		sprite != null and sprite.texture != null
		and sprite.texture.resource_path == SAMPLE_PATH
		and Vector2i(sprite.texture.get_size()) == expected_size
		and FileAccess.get_sha256(SAMPLE_PATH) == expected_sha256
	)
	preview.free()
	return valid
