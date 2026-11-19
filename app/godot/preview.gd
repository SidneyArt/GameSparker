extends Node2D

func _ready() -> void:
	var verify := OS.get_cmdline_user_args().has("verify")
	if not FileAccess.file_exists("res://manifest.json"):
		if verify:
			get_tree().quit(1)
		return
	var manifest = JSON.parse_string(FileAccess.get_file_as_string("res://manifest.json"))
	var images: Array = manifest.get("assets", []) if manifest is Dictionary else []
	if images.is_empty():
		get_tree().quit(1)
		return
	for i in range(images.size()):
		var item = images[i]
		var path := "res://" + String(item.path)
		var texture := load(path) as Texture2D
		if not texture or texture.get_size() != Vector2(item.width, item.height) or FileAccess.get_sha256(path) != item.sha256:
			push_error("PNG verification failed at " + path)
			get_tree().quit(1)
			return
		var sprite := Sprite2D.new()
		sprite.texture = texture
		sprite.position = Vector2(85 + (i % 7) * 125, 85 + floori(i / 7.0) * 100)
		sprite.scale = Vector2.ONE * minf(3.0, 80.0 / maxf(texture.get_width(), texture.get_height()))
		add_child(sprite)
		print("GAMESPARKER_ASSET %s %dx%d %s" % [item.versionId, texture.get_width(), texture.get_height(), item.sha256])
	if verify:
		await get_tree().process_frame
		print("GAMESPARKER_GODOT_OK %d" % images.size())
		get_tree().quit(0)
