$(document).ready( function () {
    M.Tooltip.init(document.querySelectorAll('.tooltipped'));
    const modalElement = document.getElementById('modal-boss-image');
    const modal = M.Modal.init(modalElement, {});
    const dialog = $(modalElement);

    // template id -> item name, loaded the first time the dialog opens
    const itemNames = new Map();
    let itemListLoading = null;

    const loadItemList = () => {
        if (!itemListLoading) {
            itemListLoading = fetch('/bosses/items').then(response => response.json()).then(items => {
                if (!Array.isArray(items)) {
                    throw new Error(items.errors?.join(', ') ?? 'Error loading item list');
                }
                const options = document.createDocumentFragment();
                for (const item of items) {
                    itemNames.set(item.id, item.name);
                    const option = document.createElement('option');
                    option.value = item.id;
                    option.label = item.name;
                    options.appendChild(option);
                }
                dialog.find('#boss-image-item-options').empty().append(options);
            }).catch(error => {
                itemListLoading = null;
                new M.Toast({text: `Error loading item names: ${error.message}`});
            });
        }
        return itemListLoading;
    };

    // dialog state for the boss currently being edited
    let state = null;

    const getItemsKey = (equipment) => Array.isArray(equipment.Items) ? 'Items' : 'items';
    const getItems = () => state.imageData.equipment[getItemsKey(state.imageData.equipment)];
    const getParentId = (item) => item.parentId ?? item.parentid;
    const newItemId = () => [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');

    const itemName = (tpl) => itemNames.get(tpl) ?? (tpl ? 'Unknown item' : '');

    // describes a loadout by its most visible gear so loadouts can be told apart in the dropdown
    const describeVariant = (variant, index) => {
        const label = variant.source === 'custom' ? 'Custom image data' : `Loadout ${index + 1}`;
        const equipment = variant.imageData.equipment;
        const items = equipment[getItemsKey(equipment)] ?? [];
        const visibleSlots = ['Headwear', 'FaceCover', 'ArmorVest', 'TacticalVest', 'FirstPrimaryWeapon'];
        const gear = visibleSlots.map(slot => items.find(i => i.slotId === slot && getParentId(i) === equipment.Id)).filter(Boolean).map(i => itemName(i._tpl));
        return gear.length ? `${label}: ${gear.join(', ')}` : label;
    };

    const renderCustomization = () => {
        const body = dialog.find('.boss-image-customization tbody').empty();
        for (const key of Object.keys(state.imageData.customization)) {
            body.append($('<tr>').append(
                $('<td>').text(key),
                $('<td>').append($('<input type="text" class="customization-input">').attr('data-key', key).val(state.imageData.customization[key])),
            ));
        }
    };

    const renderEquipment = () => {
        const body = dialog.find('.boss-image-equipment tbody').empty();
        const equipment = state.imageData.equipment;
        const items = getItems();
        const childrenOf = new Map();
        for (const item of items) {
            const parentId = getParentId(item);
            if (!childrenOf.has(parentId)) {
                childrenOf.set(parentId, []);
            }
            childrenOf.get(parentId).push(item);
        }
        const addButton = (id) => $('<a href="#!" class="btn-small btn-flat add-child" title="Attach item"><i class="material-icons">add</i></a>').attr('data-id', id);
        body.append($('<tr>').append(
            $('<td colspan="3">').append($('<b>').text('Equipment root')),
            $('<td>').append(addButton(equipment.Id)),
        ));
        const renderChildren = (parentId, depth) => {
            for (const item of childrenOf.get(parentId) ?? []) {
                body.append($('<tr>').attr('data-id', item._id).append(
                    $('<td>').css('padding-left', `${depth * 20 + 5}px`).append(
                        $('<input type="text" class="slot-input" placeholder="slot">').val(item.slotId ?? ''),
                    ),
                    $('<td>').append($('<input type="text" class="tpl-input" list="boss-image-item-options" placeholder="template id">').val(item._tpl)),
                    $('<td class="item-name">').text(itemName(item._tpl)),
                    $('<td class="no-wrap">').append(
                        addButton(item._id),
                        $('<a href="#!" class="btn-small btn-flat remove-item" title="Remove item and everything attached to it"><i class="material-icons">delete</i></a>').attr('data-id', item._id),
                    ),
                ));
                renderChildren(item._id, depth + 1);
            }
        };
        renderChildren(equipment.Id, 0);
    };

    const renderEditor = () => {
        renderCustomization();
        renderEquipment();
        if (dialog.find('.boss-image-json-editor').is(':visible')) {
            dialog.find('.boss-image-json').val(JSON.stringify(state.imageData, null, 4));
        }
    };

    const loadVariant = (index) => {
        state.imageData = structuredClone(state.variants[index].imageData);
        renderEditor();
    };

    const setImage = (container, link, alt, wrapInLink) => {
        const img = $('<img>').attr('src', link).attr('alt', alt);
        container.empty().append(wrapInLink ? $('<a>').attr('href', link).attr('target', '_blank').append(img) : img);
    };

    const resetDialog = () => {
        dialog.find('.boss-image-current').empty();
        dialog.find('.boss-image-generated').html('<span class="grey-text">Click Generate to preview</span>');
        dialog.find('.boss-image-variant').empty();
        dialog.find('.boss-image-customization tbody, .boss-image-equipment tbody').empty();
        dialog.find('.boss-image-json-editor').hide();
        dialog.find('.boss-image-tree-editor').show();
        dialog.find('.boss-image-toggle-json').text('Edit as JSON');
        dialog.find('.boss-image-save').addClass('disabled');
    };

    $('a.regenerate-boss-image').click(function(event){
        event.preventDefault();
        const button = $(this);
        const bossId = button.data('boss-id');
        const gameMode = button.data('game-mode');
        state = {bossId, gameMode, variants: [], imageData: null, token: null};
        resetDialog();
        dialog.find('.boss-image-title').text(`${button.data('boss-name')} (${bossId})`);
        dialog.find('.boss-image-generate').addClass('disabled');
        modal.open();
        Promise.all([
            fetch(`/bosses/${encodeURIComponent(bossId)}/image-data?gameMode=${encodeURIComponent(gameMode)}`).then(response => response.json()),
            loadItemList(),
        ]).then(([data]) => {
            if (state?.bossId !== bossId) {
                return;
            }
            for (const error of data.errors) {
                new M.Toast({text: error});
            }
            if (data.errors.length > 0) {
                return;
            }
            state.variants = data.variants;
            if (data.posterLink) {
                setImage(dialog.find('.boss-image-current'), data.posterLink, `${bossId} current poster`, true);
            } else {
                dialog.find('.boss-image-current').html('<span class="grey-text">None</span>');
            }
            const select = dialog.find('.boss-image-variant');
            state.variants.forEach((variant, index) => {
                select.append($('<option>').val(index).text(describeVariant(variant, index)));
            });
            loadVariant(0);
            dialog.find('.boss-image-generate').removeClass('disabled');
        }).catch(error => {
            new M.Toast({text: error.message});
        });
    });

    dialog.on('change', '.boss-image-variant', function() {
        loadVariant(Number($(this).val()));
    });

    dialog.on('change', '.customization-input', function() {
        state.imageData.customization[$(this).data('key')] = $(this).val().trim();
    });

    dialog.on('change', '.slot-input', function() {
        const item = getItems().find(i => i._id === $(this).closest('tr').attr('data-id'));
        item.slotId = $(this).val().trim();
    });

    // 'input' fires when a datalist option is picked, so the name updates right away
    dialog.on('input change', '.tpl-input', function() {
        const row = $(this).closest('tr');
        const item = getItems().find(i => i._id === row.attr('data-id'));
        item._tpl = $(this).val().trim();
        row.find('.item-name').text(itemName(item._tpl));
    });

    dialog.on('click', '.remove-item', function(event) {
        event.preventDefault();
        const removeIds = new Set([String($(this).attr('data-id'))]);
        // also remove everything attached to the removed item
        let found = true;
        while (found) {
            found = false;
            for (const item of getItems()) {
                if (!removeIds.has(item._id) && removeIds.has(getParentId(item))) {
                    removeIds.add(item._id);
                    found = true;
                }
            }
        }
        const equipment = state.imageData.equipment;
        equipment[getItemsKey(equipment)] = getItems().filter(item => !removeIds.has(item._id));
        renderEditor();
    });

    dialog.on('click', '.add-child', function(event) {
        event.preventDefault();
        const items = getItems();
        // match the parent key casing used by the existing data
        const parentKey = items.some(i => 'parentid' in i) && !items.some(i => 'parentId' in i) ? 'parentid' : 'parentId';
        const newItem = {_id: newItemId(), _tpl: ''};
        newItem[parentKey] = String($(this).attr('data-id'));
        newItem.slotId = '';
        items.push(newItem);
        renderEditor();
        dialog.find(`.boss-image-equipment tr[data-id="${newItem._id}"] .slot-input`).focus();
    });

    dialog.on('click', '.boss-image-toggle-json', function(event) {
        event.preventDefault();
        if (!state?.imageData) {
            return;
        }
        const jsonEditor = dialog.find('.boss-image-json-editor');
        if (jsonEditor.is(':visible')) {
            jsonEditor.hide();
            dialog.find('.boss-image-tree-editor').show();
            $(this).text('Edit as JSON');
            return;
        }
        dialog.find('.boss-image-json').val(JSON.stringify(state.imageData, null, 4));
        dialog.find('.boss-image-tree-editor').hide();
        jsonEditor.show();
        $(this).text('Edit as list');
    });

    dialog.on('click', '.boss-image-json-apply', function(event) {
        event.preventDefault();
        try {
            const imageData = JSON.parse(dialog.find('.boss-image-json').val());
            if (!imageData?.customization || !imageData?.equipment?.Id || !Array.isArray(imageData.equipment.Items ?? imageData.equipment.items)) {
                throw new Error('JSON must have customization and equipment (with Id and items)');
            }
            state.imageData = imageData;
            renderEditor();
            new M.Toast({text: 'JSON applied'});
        } catch (error) {
            new M.Toast({text: `Invalid JSON: ${error.message}`});
        }
    });

    dialog.on('click', '.boss-image-generate', function(event) {
        event.preventDefault();
        const button = $(this);
        if (button.hasClass('disabled') || !state?.imageData) {
            return;
        }
        if (dialog.find('.boss-image-json-editor').is(':visible')) {
            new M.Toast({text: 'Apply or close the JSON editor before generating'});
            return;
        }
        const missing = getItems().filter(item => !item._tpl);
        if (missing.length > 0) {
            new M.Toast({text: `${missing.length} item(s) have no template id`});
            return;
        }
        const bossId = state.bossId;
        button.addClass('disabled');
        dialog.find('.boss-image-generated').html('<div class="progress"><div class="indeterminate"></div></div>');
        fetch(`/bosses/${encodeURIComponent(bossId)}/image/preview`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({imageData: state.imageData}),
        }).then(response => response.json()).then(data => {
            if (state?.bossId !== bossId) {
                return;
            }
            for (const error of data.errors) {
                new M.Toast({text: error});
            }
            if (data.errors.length > 0) {
                dialog.find('.boss-image-generated').html('<span class="red-text">Generation failed</span>');
                return;
            }
            state.token = data.token;
            setImage(dialog.find('.boss-image-generated'), data.image, `${bossId} generated image`, false);
            dialog.find('.boss-image-save').removeClass('disabled');
        }).catch(error => {
            dialog.find('.boss-image-generated').html('<span class="red-text">Generation failed</span>');
            new M.Toast({text: error.message});
        }).finally(() => {
            button.removeClass('disabled');
        });
    });

    dialog.on('click', '.boss-image-save', function(event) {
        event.preventDefault();
        const button = $(this);
        if (button.hasClass('disabled') || !state?.token) {
            return;
        }
        const bossId = state.bossId;
        button.addClass('disabled');
        fetch(`/bosses/${encodeURIComponent(bossId)}/image/save`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({token: state.token, gameMode: state.gameMode}),
        }).then(response => response.json()).then(data => {
            for (const error of data.errors) {
                new M.Toast({text: error});
            }
            if (data.errors.length > 0) {
                button.removeClass('disabled');
                return;
            }
            new M.Toast({text: data.message});
            // the same boss can appear on several maps
            $(`tr[data-boss-id="${bossId}"]`).each(function() {
                const row = $(this);
                setImage(row.find('td.boss-portrait'), data.portraitLink, `${bossId} portrait`, false);
                setImage(row.find('td.boss-poster'), data.posterLink, `${bossId} poster`, true);
            });
            if (state?.bossId === bossId) {
                state.token = null;
                modal.close();
            }
        }).catch(error => {
            button.removeClass('disabled');
            new M.Toast({text: error.message});
        });
    });
});
