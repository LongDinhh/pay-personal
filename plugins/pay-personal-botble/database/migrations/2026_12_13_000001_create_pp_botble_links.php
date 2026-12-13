<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::create('pp_botble_links', function (Blueprint $table): void {
            $table->unsignedBigInteger('order_id')->primary();
            $table->string('order_code', 40)->unique();
            $table->string('slug', 32)->nullable()->unique();
            $table->string('binding', 64);
            $table->unsignedBigInteger('amount');
            $table->text('metadata');
            $table->string('expires_at', 32)->nullable();
            $table->string('state', 16);
            $table->unsignedBigInteger('checked_at')->default(0);
            $table->index(['state', 'checked_at']);
            $table->timestamps();
        });
    }

    public function down(): void
    {
        // Never discard a paid or unresolved order binding as part of rollback.
        if (\Illuminate\Support\Facades\DB::table('pp_botble_links')->exists()) {
            throw new RuntimeException('Archive and reconcile Pay Personal records before rollback.');
        }
        Schema::dropIfExists('pp_botble_links');
    }
};
