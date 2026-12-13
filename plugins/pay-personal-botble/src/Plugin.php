<?php

declare(strict_types=1);

namespace Botble\PayPersonalBotble;

use Botble\PluginManagement\Abstracts\PluginOperationAbstract;

final class Plugin extends PluginOperationAbstract
{
    public static function activate(): void {}
    public static function deactivate(): void {}
    public static function remove(): void
    {
        // Keep order mappings even after removal: dropping them would lose reconciliation history.
    }
}
