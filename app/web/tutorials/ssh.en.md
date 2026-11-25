# Connect to an SSH host and open a project

## Add an SSH host
Open **Settings → Host Management → Add Host**. Enter a display name and an SSH destination such as render-host or ssh://user@host:22. If the remote workspace service uses a password, enter it in the optional field, then connect and save.

![Add SSH Host form](./screens/ssh-add.webp)

## Verify and open a project
Use **Test Connection** on the host overview. In the project picker, select that host from the dropdown next to search and choose a project. It opens in the current window.

![Host Management shows connection and project counts](./screens/ssh-management.webp)

## Troubleshoot connection issues
Check the SSH destination, account, and port. If SSH connects but projects are missing, verify that the Game Sparker workspace service is running under the intended account, then retry.
