# Connect to an SSH host and open a project

## Add an SSH host
Open **Settings → Host Management → Add Host**. Use a display name such as Farm Demo. The screenshot uses `ssh://demo@farm-host.example:22` as an example. Enter your own SSH destination, supply the workspace service password if configured, and choose **Connect and Save**.

![Example SSH name and destination for the Pixel Farm workspace](./screens/ssh-add.webp)

## Verify and open a project
Use **Test Connection** on the host overview. Select the host in the project picker, then open its existing Pixel Farm project. To create a farm on the host, open **Home → Project Templates → Pixel Farm**, choose the SSH host, and select a remote parent folder.

![Choose an SSH host in the Pixel Farm template dialog](./screens/ssh-management.webp)

## Troubleshoot connection issues
Check the SSH destination, account, and port. If SSH connects but projects are missing, verify that the Game Sparker workspace service is running under the intended account, then retry.
